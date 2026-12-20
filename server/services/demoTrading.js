// =============================================================================
//  demoTrading.js — DEMO live execution & monitoring (clearly simulated).
//
//  After a strategy passes the Approval Gate, deployStrategy() opens a DEMO
//  position using the REAL server-side risk engine (ATR sizing + stops). The
//  "live" feed is a transparent simulated price walk; tick() marks positions
//  to market and closes them when a stop/take-profit is hit. Everything is
//  labelled DEMO and flows through the same risk controls as real trading would.
// =============================================================================
import { config } from '../config.js';
import { state, nextId, persistDeployment } from '../store/store.js';
import { audit } from '../store/audit.js';
import {
  openDemoPosition, closeDemoPosition, markToMarket, canTrade, enforceDailyLossLimit,
} from '../risk/riskManager.js';
import { preTradeCheck, enforceRealtime, enforceFlatten, holdOk } from '../risk/propRules.js';
import { evaluateNewsGuard } from './newsGuard.js';

// Deterministic-ish price walk per symbol (seeded by a counter for visible motion).
const lastPrices = new Map(); // symbol -> price
let tickSeq = 0;

// ---------------------------------------------------------------------------
//  SYNTHETIC-data entry rule (owner-specified, replaces the old hard block).
//
//  When the sizing OHLCV is SYNTHETIC we no longer refuse outright. Instead we
//  compare three directional reads that the pipeline already produced and decide
//  honestly whether to open:
//    (a) analysisDirection  — the PRICE/technical bias from the synthetic
//                             analysis (regime trend + MACD).
//    (b) newsDirection      — the NEWS/sentiment bias (sentiment agent + macro
//                             risk tilt).
//    (c) confluenceConfirmation — whether the chart-confluence agent confirms a
//                             tradeable setup (7-point checklist, tier >= half).
//  NOTE: demo positions are long-only in Phase 1, so a confirmed setup confirms
//  the LONG (bullish) side; shorting is not supported yet.
// ---------------------------------------------------------------------------

/** (a) Technical/price direction implied by the (synthetic) analysis. */
function analysisDirection(run) {
  const regime = run.regime || {};
  const ind = run.indicators || {};
  if (regime.trending && regime.trendDirection === 'up') return 'bullish';
  if (regime.trending && regime.trendDirection === 'down') return 'bearish';
  // Fall back to MACD vs its signal line when the regime isn't decisive.
  if (ind.macd != null && ind.macdSignal != null) {
    if (ind.macd > ind.macdSignal) return 'bullish';
    if (ind.macd < ind.macdSignal) return 'bearish';
  }
  return 'neutral';
}

/** (b) News/sentiment direction from the sentiment agent (+ macro risk tilt). */
function newsDirection(run) {
  const label = String(run.sentiment?.label || '').toLowerCase();
  if (label.includes('bull')) return 'bullish';
  if (label.includes('bear')) return 'bearish';
  const tilt = String(run.macro?.riskTilt || '').toLowerCase();
  if (tilt === 'risk-on') return 'bullish';
  if (tilt === 'risk-off') return 'bearish';
  return 'neutral'; // neutral / unknown
}

/** (c) Chart-confluence confirmation for the selected strategy. */
function confluenceConfirmation(run, strat) {
  const conf = strat.confluence || run.confluenceById?.[strat.id] || null;
  if (!conf) return { confirms: false, direction: 'neutral', score: null, tier: 'none' };
  // tier 'none' (0-2) = no-trade; 'half'/'full' (>=3) confirms the setup.
  const confirms = conf.tier === 'full' || conf.tier === 'half';
  // Long-only demo: a confirmed setup confirms the LONG (bullish) side.
  return { confirms, direction: confirms ? 'bullish' : 'neutral', score: conf.score, tier: conf.tier };
}

/**
 * Decide whether a NEW demo entry may open when the sizing data is SYNTHETIC.
 * @returns {{ allow:boolean, reason:string, synthDir:string, newsDir:string,
 *             confluence:object, dataSource:'synthetic' }}
 */
export function evaluateSyntheticEntry(run, strat) {
  const synthDir = analysisDirection(run);
  const newsDir = newsDirection(run);
  const conf = confluenceConfirmation(run, strat);
  const base = { synthDir, newsDir, confluence: conf, dataSource: 'synthetic' };
  const confLabel = `${conf.score ?? 'n/a'}/7 (${conf.tier})`;

  // News neutral/unknown → require chart confluence before opening on synthetic.
  if (newsDir === 'neutral') {
    if (conf.confirms) {
      return { allow: true, ...base,
        reason: `news direction neutral/unknown, but chart confluence confirms ${confLabel} — opening in the confluence direction (${conf.direction}).` };
    }
    return { allow: false, ...base,
      reason: `news direction neutral/unknown and chart confluence does NOT confirm ${confLabel} — awaiting chart confluence, no entry.` };
  }

  // Synthetic analysis AGREES with news → allow.
  if (synthDir !== 'neutral' && synthDir === newsDir) {
    return { allow: true, ...base,
      reason: `synthetic analysis direction (${synthDir}) aligns with news direction (${newsDir}) — synthetic aligns with news; entry allowed.` };
  }

  // Synthetic analysis and news OPPOSE → wait for chart confluence.
  const opposes = (synthDir === 'bullish' && newsDir === 'bearish')
    || (synthDir === 'bearish' && newsDir === 'bullish');
  if (opposes) {
    if (conf.confirms) {
      return { allow: true, ...base,
        reason: `synthetic (${synthDir}) vs news (${newsDir}) disagree, but chart confluence confirms ${confLabel} — following the confluence direction (${conf.direction}).` };
    }
    return { allow: false, ...base,
      reason: `synthetic vs news disagree (${synthDir} vs ${newsDir}), awaiting chart confluence ${confLabel} — not confirmed, no entry.` };
  }

  // Remaining case: synthDir neutral while news is directional → require confluence.
  if (conf.confirms) {
    return { allow: true, ...base,
      reason: `synthetic analysis direction neutral while news is ${newsDir}; chart confluence confirms ${confLabel} — opening in the confluence direction.` };
  }
  return { allow: false, ...base,
    reason: `synthetic analysis direction neutral and no confluence confirmation ${confLabel} — awaiting chart confluence, no entry.` };
}

/**
 * Deploy an APPROVED strategy to DEMO. The route layer enforces that approval
 * happened and logs it; here we create the deployment + open the demo position.
 */
export function deployStrategy({ strategyId, approvedBy = 'user' }) {
  const run = state.lastRun;
  if (!run) return { ok: false, error: 'No pipeline run available. Run the pipeline first.' };
  const strat = run.strategies.find((s) => s.id === strategyId);
  if (!strat) return { ok: false, error: `Strategy "${strategyId}" not found in the latest run.` };

  // --- HARD GATE 1: news guard (skill Step 1) -----------------------------
  // Step 1 is a gate: if it blocks, NO new demo entry is opened, whatever the
  // analysis says. Basis is ILLUSTRATIVE/APPROXIMATE (not a real red-folder feed).
  const newsGuard = evaluateNewsGuard();
  if (newsGuard.blockNewEntries) {
    audit('news-guard',
      `REFUSED to open DEMO position on ${run.symbol}: inside the news-guard no-trade window. ${newsGuard.reason}`,
      { symbol: run.symbol, strategyId, window: newsGuard.window, basis: newsGuard.basis }, approvedBy);
    return {
      ok: false,
      blockedBy: 'news-guard',
      newsGuard,
      error: `News guard: no new demo entries inside the no-trade window (${newsGuard.window ? `${newsGuard.window.startET}–${newsGuard.window.endET}` : 'fail-closed'}). Basis: ILLUSTRATIVE/APPROXIMATE calendar.`,
    };
  }

  // --- GATE 2: SYNTHETIC sizing data — CONDITIONAL rule (owner-specified) ----
  // We no longer HARD-refuse every synthetic-data entry. When the sizing OHLCV is
  // synthetic we decide by comparing the synthetic ANALYSIS direction with the
  // NEWS direction, falling back to CHART CONFLUENCE (see evaluateSyntheticEntry):
  //   • synthetic agrees with news  → allow (labelled SYNTHETIC: "aligns with news")
  //   • synthetic vs news disagree  → wait for confluence; allow only if the
  //                                   confluence agent confirms, then follow it
  //   • news neutral/unknown        → require confluence before opening
  // Labelled synthetic data stays allowed in charts/breadth/backtest; this rule
  // only governs OPENING A NEW DEMO POSITION. The red-folder news-window gate
  // above still applies unchanged.
  if (run.dataSource === 'synthetic') {
    const syn = evaluateSyntheticEntry(run, strat);
    audit('news-guard',
      `${syn.allow ? 'ALLOWED' : 'REFUSED'} DEMO entry on ${run.symbol} [SYNTHETIC sizing data]: ${syn.reason}`,
      { symbol: run.symbol, strategyId, dataSource: 'synthetic', synthDir: syn.synthDir, newsDir: syn.newsDir, confluence: syn.confluence }, approvedBy);
    if (!syn.allow) {
      return {
        ok: false,
        blockedBy: 'synthetic-data',
        dataSource: 'synthetic',
        syntheticDecision: syn,
        error: `Refused [SYNTHETIC data]: ${syn.reason}`,
      };
    }
    // Allowed → fall through and open the position (clearly SYNTHETIC-labelled on
    // the deployment record below).
  }

  const gate = canTrade();
  if (!gate.ok) return { ok: false, error: `Risk engine blocked deployment: ${gate.reason}` };

  // Prop-rule pre-trade check (no-hedging + halted/soft/hard breach guard).
  const pre = preTradeCheck({ side: 'long', symbol: run.symbol });
  if (!pre.ok) return { ok: false, error: `Prop rules blocked deployment: ${pre.blocks.join(' ')}` };

  const entryPrice = run.indicators?.price;
  const atrValue = run.indicators?.atr14;
  if (!entryPrice || !atrValue) return { ok: false, error: 'Missing price/ATR from the latest run.' };

  const deployment = {
    id: nextId('dep'),
    strategyId,
    strategyName: strat.name,
    symbol: run.symbol,
    dataSource: run.dataSource,
    approvedBy,
    approvedAt: new Date().toISOString(),
    status: 'live-demo',
  };
  state.deployments.push(deployment);
  persistDeployment(deployment); // durable: survives restart
  lastPrices.set(run.symbol, entryPrice);

  const opened = openDemoPosition({
    deploymentId: deployment.id,
    symbol: run.symbol,
    entryPrice,
    atrValue,
    strategyName: strat.name,
  });
  if (!opened.ok) {
    deployment.status = 'blocked';
    persistDeployment(deployment); // durable: reflect blocked status
    return { ok: false, error: opened.error, deployment };
  }

  audit('deploy', `Strategy "${strat.name}" deployed to DEMO on ${run.symbol}`, { deploymentId: deployment.id }, approvedBy);
  return { ok: true, deployment, position: opened.position };
}

/**
 * Advance the simulated DEMO feed one step: move prices, mark to market, and
 * close any position whose stop or take-profit is touched.
 */
export function tick() {
  tickSeq++;
  const open = state.positions.filter((p) => p.status === 'open');
  const priceMap = {};

  for (const p of open) {
    let px = lastPrices.get(p.symbol) ?? p.entry;
    // Small random walk with slight upward drift so demo trades resolve visibly.
    const shock = Math.sin(tickSeq / 3 + p.symbol.length) * 0.004 + (Math.random() - 0.48) * 0.012;
    px = Math.max(0.01, px * (1 + shock));
    lastPrices.set(p.symbol, px);
    priceMap[p.symbol] = px;
  }

  markToMarket(priceMap);

  // Close on stop / take-profit — but only after the MINIMUM HOLD has elapsed.
  // A discretionary stop/TP exit is deferred until the position is at least
  // config.risk.minHoldSeconds old (holdOk). Compliance/safety flattens
  // (deadline, same-trading-day, trailing-DD breach) run below and OVERRIDE this
  // age gate, so a safety flatten is never blocked by the minimum hold.
  for (const p of open) {
    const px = priceMap[p.symbol];
    if (px == null) continue;
    const wantsExit = px <= p.stop || px >= p.takeProfit;
    if (wantsExit && !holdOk(p)) {
      // Youngest discretionary exit is deferred; log once per position to avoid
      // per-tick spam, then skip until the minimum hold is satisfied.
      if (!p.minHoldDeferred) {
        p.minHoldDeferred = true;
        audit('demoTrading',
          `Minimum-hold: deferring ${p.symbol} ${px <= p.stop ? 'stop-loss' : 'take-profit'} exit until the trade is ≥ ${config.risk.minHoldSeconds ?? 11}s old.`,
          { positionId: p.id, symbol: p.symbol }, 'demoTrading');
      }
      continue;
    }
    if (px <= p.stop) closeDemoPosition(p.id, p.stop, 'stop-loss');
    else if (px >= p.takeProfit) closeDemoPosition(p.id, p.takeProfit, 'take-profit');
  }

  // SAME-TRADING-DAY rule — force-flatten any position still open from a prior
  // ET trading day. Enforced here too (not only in the watch loop) so the rule
  // still holds even when the watch loop is paused. session=null is safe: the
  // same-trading-day trigger runs before the deadline trigger's session guard.
  try { enforceFlatten(null); } catch { /* never let enforcement crash the tick */ }

  enforceDailyLossLimit();
  // Prop-rule real-time enforcement: trailing-DD HARD breach + daily-loss SOFT
  // breach, evaluated against net-liq (incl. unrealized) after mark-to-market.
  enforceRealtime();
  return {
    positions: state.positions.slice(-20),
    prices: Object.fromEntries(Object.entries(priceMap).map(([k, v]) => [k, +v.toFixed(2)])),
  };
}

export function listDeployments() {
  return state.deployments;
}
