// =============================================================================
//  demoTrading.js — DEMO live execution & monitoring (clearly simulated).
//
//  After a strategy passes the Approval Gate, deployStrategy() opens a DEMO
//  position using the REAL server-side risk engine (ATR sizing + stops). The
//  "live" feed is a transparent simulated price walk; tick() marks positions
//  to market and closes them when a stop/take-profit is hit. Everything is
//  labelled DEMO and flows through the same risk controls as real trading would.
// =============================================================================
import { state, nextId, persistDeployment } from '../store/store.js';
import { audit } from '../store/audit.js';
import {
  openDemoPosition, closeDemoPosition, markToMarket, canTrade, enforceDailyLossLimit,
} from '../risk/riskManager.js';
import { preTradeCheck, enforceRealtime } from '../risk/propRules.js';
import { evaluateNewsGuard } from './newsGuard.js';

// Deterministic-ish price walk per symbol (seeded by a counter for visible motion).
const lastPrices = new Map(); // symbol -> price
let tickSeq = 0;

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

  // --- HARD GATE 2: fail-closed on SYNTHETIC sizing data (skill Step 4) -----
  // Never open a new demo entry when the OHLCV used to size/open the position is
  // synthetic/fallback data. (Labelled synthetic fallback stays allowed for
  // charts / illustrative views elsewhere — this only blocks NEW entries.)
  if (run.dataSource === 'synthetic') {
    audit('news-guard',
      `REFUSED to open DEMO position on ${run.symbol}: sizing OHLCV is SYNTHETIC (fallback). No entries on synthetic/placeholder data (skill Step 4).`,
      { symbol: run.symbol, strategyId, dataSource: 'synthetic' }, approvedBy);
    return {
      ok: false,
      blockedBy: 'synthetic-data',
      dataSource: 'synthetic',
      error: 'Refused: the sizing data for this run is SYNTHETIC (live source was unavailable). Per the market-data-news-guard skill (Step 4), no new demo entry is opened on synthetic/placeholder/fallback data. Re-run the pipeline once a REAL (Yahoo) quote is available.',
    };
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

  // Close on stop / take-profit.
  for (const p of open) {
    const px = priceMap[p.symbol];
    if (px == null) continue;
    if (px <= p.stop) closeDemoPosition(p.id, p.stop, 'stop-loss');
    else if (px >= p.takeProfit) closeDemoPosition(p.id, p.takeProfit, 'take-profit');
  }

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
