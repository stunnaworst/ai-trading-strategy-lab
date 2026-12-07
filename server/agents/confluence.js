// =============================================================================
//  Agent — Confluence Scoring (the KB's 7-POINT CHECKLIST, the backbone of
//  "most confident trades"). See 07_setups_and_confluence_checklist.md.
//
//  For each candidate strategy we score the 7 checks (1 point each) using the
//  demo signals we actually have, mapped honestly to each check:
//    1. HTF trend agrees            (regime agent: SMA50 slope / direction)
//    2. At a key level (VWAP/level) (price near SMA20/50 or a Donchian edge — a
//                                    documented daily proxy for VWAP/levels)
//    3. Regime fits the setup       (regime agent trend-vs-range × family)
//    4. Internals confirm           (DEMO $ADD/$VOLD/$TICK breadth proxy)
//    5. Within/breaking expected    (ATR%-based expected-move proxy vs 1-day move)
//       move
//    6. No high-impact news <30 min (macro econ-calendar window)
//    7. Clear stop, R:R >= 1.5-2:1  (risk engine ATR stop/TP multiples)
//
//  Score → size tier (KB): 5-7 full · 3-4 half · 0-2 no-trade.
//  Every check carries a KB citation (file:line) so the decision is auditable.
// =============================================================================
import { search } from '../services/knowledge.js';

export const meta = { id: 'confluence', name: 'Confluence Scoring', emoji: '🎯' };

/** One KB citation (file:Lline) for a tailored query, computed at call time. */
function kb(query) {
  const [hit] = search(query, 1);
  return hit ? `${hit.file}:L${hit.line}` : null;
}

// Families we treat as momentum/directional vs mean-reverting.
const MOMENTUM = new Set(['Trend', 'Breakout']);

/**
 * Score one candidate against the 7-point checklist.
 * @returns {{score:number, max:number, tier:string, tierLabel:string,
 *            checks:object[], reasoning:string}}
 */
export function scoreConfluence(candidate, ctx) {
  const regime = ctx.regime || {};
  const ind = ctx.indicators?.latest || {};
  const internals = ctx.internals || {};
  const macro = ctx.macro || {};
  const bars = ctx.bars || [];
  const risk = ctx.riskPolicy || { atrStopMultiple: 2, atrTakeProfitMultiple: 3 };

  const family = candidate.family;
  const isMomentum = MOMENTUM.has(family);
  const price = ind.price ?? bars[bars.length - 1]?.close ?? 0;
  const prevClose = bars[bars.length - 2]?.close ?? price;
  const oneDayPct = prevClose ? ((price - prevClose) / prevClose) * 100 : 0;
  const atrPct = regime.atrPct ?? (ind.atr14 && price ? (ind.atr14 / price) * 100 : 0);

  const checks = [];
  const add = (key, label, pass, detail, kbQuery) =>
    checks.push({ key, label, pass: !!pass, detail, kb: kb(kbQuery) });

  // --- 1. Higher-timeframe trend agrees ------------------------------------
  const slope = regime.slopePct ?? 0;
  const trendAgrees = isMomentum
    ? (regime.trending && regime.trendDirection === 'up')      // ride up-trends long
    : (slope > -2);                                            // MR: ok unless strong downtrend
  add('htf_trend', 'HTF trend agrees', trendAgrees,
    `SMA50 slope ${slope.toFixed(2)}% (${regime.trendDirection || '—'}); family ${family} wants `
    + `${isMomentum ? 'an up-trend' : 'a non-downtrend / range'}.`,
    'higher timeframe trend direction market structure');

  // --- 2. At a key level (VWAP / level proxy) ------------------------------
  const sma20 = ind.sma20, sma50 = ind.sma50;
  const nearSMA = [sma20, sma50].some((lv) => lv && Math.abs(price - lv) / price <= 0.015);
  // Donchian-edge proxy over the last 20 bars.
  const look = bars.slice(-20);
  const hi = Math.max(...look.map((b) => b.high));
  const lo = Math.min(...look.map((b) => b.low));
  const nearEdge = price >= hi * 0.99 || price <= lo * 1.01;
  const atLevel = nearSMA || nearEdge;
  add('key_level', 'At a key level', atLevel,
    `${nearSMA ? 'Near SMA20/50 ' : ''}${nearEdge ? 'Near 20-bar range edge ' : ''}`.trim()
    || `Price ${price} not near SMA20/50 or the 20-bar range edge (daily proxy for VWAP/levels).`,
    'price at key level VWAP volume node');

  // --- 3. Regime fits the setup --------------------------------------------
  const regimeFits = candidate.regimeFit === 'high'
    || (family === 'Breakout' && regime.highVolatility);
  add('regime_fit', 'Regime fits setup', regimeFits,
    `Regime "${regime.label || '—'}"; candidate regime-fit = ${candidate.regimeFit || 'n/a'}.`,
    'gamma regime fits the setup fade momentum');

  // --- 4. Internals confirm -------------------------------------------------
  const internalsConfirm = internals.bias === 'bullish' && internals.confirming;
  add('internals', 'Internals confirm', internalsConfirm,
    `$ADD proxy ${internals.addProxy ?? '—'} (${internals.bias || 'n/a'}), `
    + `${internals.confirming ? 'above' : 'below'} the confirming threshold [DEMO proxy].`,
    'internals ADD VOLD TICK confirm the move breadth');

  // --- 5. Within / breaking expected move ----------------------------------
  const emPct = atrPct || 1;
  const withinEM = Math.abs(oneDayPct) <= emPct;
  const breakingEM = oneDayPct >= emPct * 0.8;
  const emPass = isMomentum ? breakingEM : withinEM;
  add('expected_move', 'Within/breaking expected move', emPass,
    `1-day move ${oneDayPct.toFixed(2)}% vs expected-move proxy ±${emPct.toFixed(2)}% (ATR-based); `
    + `${isMomentum ? 'breakout wants expansion' : 'mean-reversion wants inside the range'}.`,
    'expected move range straddle rule of 16 fade the edge');

  // --- 6. No high-impact news in the next 30 min ---------------------------
  const newsClear = !(macro.calendar?.highImpactWithin30);
  const nextEv = macro.calendar?.nextHighImpact;
  add('news_clear', 'No high-impact news <30 min', newsClear,
    nextEv ? `Next high-impact window: ${nextEv.label} in ~${nextEv.minutesAway} min.`
      : 'No high-impact window within 30 minutes (built-in recurring calendar).',
    'no high-impact news event in the next 30 minutes calendar');

  // --- 7. Clear stop with R:R >= 1.5-2:1 -----------------------------------
  const rr = risk.atrStopMultiple ? risk.atrTakeProfitMultiple / risk.atrStopMultiple : 0;
  const rrPass = rr >= 1.5;
  add('rr', 'Clear stop, R:R >= 1.5', rrPass,
    `ATR stop ×${risk.atrStopMultiple}, TP ×${risk.atrTakeProfitMultiple} → R:R ${rr.toFixed(2)}:1.`,
    'reward to risk 1.5 2:1 define the stop before entering');

  const score = checks.filter((c) => c.pass).length;
  const { tier, tierLabel } = sizeTier(score);
  const reasoning = `Confluence ${score}/7 → ${tierLabel}. `
    + `Passed: ${checks.filter((c) => c.pass).map((c) => c.label).join(', ') || 'none'}.`;

  return { score, max: 7, tier, tierLabel, checks, reasoning };
}

/** KB sizing: 5-7 full · 3-4 half · 0-2 no-trade. */
export function sizeTier(score) {
  if (score >= 5) return { tier: 'full', tierLabel: 'FULL size (5-7)' };
  if (score >= 3) return { tier: 'half', tierLabel: 'HALF size (3-4)' };
  return { tier: 'none', tierLabel: 'NO-TRADE (0-2)' };
}

/** Size multiplier applied to risk-per-trade from the tier. */
export function tierMultiplier(tier) {
  return tier === 'full' ? 1 : tier === 'half' ? 0.5 : 0;
}

// ---------------------------------------------------------------------------
//  Agent entry point: score every candidate, attach to ctx, return a card.
// ---------------------------------------------------------------------------
export function run(ctx) {
  const candidates = ctx.candidates || [];
  const byId = {};
  for (const c of candidates) {
    const res = scoreConfluence(c, ctx);
    byId[c.id] = res;
    c.confluence = res; // attach for downstream ranking + cards
  }
  ctx.confluenceById = byId;

  // Report the best-scoring candidate in the agent card.
  const best = candidates.slice().sort((a, b) => (b.confluence?.score || 0) - (a.confluence?.score || 0))[0];
  const bc = best?.confluence;
  const reasoning = best
    ? `Top confluence: ${best.name} scored ${bc.score}/7 → ${bc.tierLabel}. `
      + `The 7-point checklist (KB 07) is the backbone of "most confident" ranking + sizing.`
    : 'No candidates to score.';

  return {
    ...meta,
    status: 'done',
    inputs: { candidates: candidates.length, checklist: '7-point (KB 07)' },
    outputs: {
      top: best ? { id: best.id, name: best.name, score: bc.score, tier: bc.tier } : null,
      scores: candidates.map((c) => ({ id: c.id, name: c.name, score: c.confluence.score, tier: c.confluence.tier })),
    },
    reasoning,
  };
}
