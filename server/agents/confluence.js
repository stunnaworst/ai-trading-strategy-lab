// =============================================================================
//  Agent — Confluence Scoring (the KB's 7-POINT CHECKLIST, the backbone of
//  "most confident trades"). See 07_setups_and_confluence_checklist.md.
//
//  For each candidate strategy we score the 7 checks (1 point each) using the
//  readings we actually have, mapped honestly to each check:
//    1. Trend agrees                (regime agent: SMA50 move in ATRs)
//    2. At a key level              (within half an ATR of SMA20/50 or the
//                                    20-bar high/low)
//    3. Regime fits the setup       (trend-vs-range x strategy family)
//    4. NQ and ES agree             (both up since the session opened)
//    5. Expected move               (last bar's move against ATR)
//    6. No high-impact news <30 min (built-in recurring windows)
//    7. Reward at least 1.5x risk   (risk engine stop and target)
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
  const atrPts = ctx.indicators?.atrValue || ind.atr14 || 0;
  const lastMove = price - prevClose; // points
  const pts = (n) => `${n.toFixed(2)} pts`;

  const checks = [];
  const add = (key, label, pass, detail, kbQuery) =>
    checks.push({ key, label, pass: !!pass, detail, kb: kb(kbQuery) });

  // --- 1. Higher-timeframe trend agrees ------------------------------------
  const slope = regime.slopeAtr ?? 0;
  const trendAgrees = isMomentum
    ? (regime.trending && regime.trendDirection === 'up')      // ride up-trends long
    : (slope > -1.5);                                          // mean-reversion: not in a downtrend
  add('htf_trend', 'Trend agrees', trendAgrees,
    `SMA50 moved ${slope.toFixed(1)} ATR in 20 bars (${regime.trending ? regime.trendDirection : 'flat'}); ${family} wants `
    + `${isMomentum ? 'an up-trend' : 'a non-downtrend / range'}.`,
    'higher timeframe trend direction market structure');

  // --- 2. At a key level (VWAP / level proxy) ------------------------------
  const sma20 = ind.sma20, sma50 = ind.sma50;
  const nearSMA = [sma20, sma50].some((lv) => lv && Math.abs(price - lv) <= 0.5 * atrPts);
  // Edge of the last 20 bars' range.
  const look = bars.slice(-20);
  const hi = Math.max(...look.map((b) => b.high));
  const lo = Math.min(...look.map((b) => b.low));
  const nearEdge = price >= hi - 0.5 * atrPts || price <= lo + 0.5 * atrPts;
  const atLevel = nearSMA || nearEdge;
  add('key_level', 'At a key level', atLevel,
    [nearSMA && 'Near SMA20 or SMA50', nearEdge && 'Near the 20-bar high or low'].filter(Boolean).join('. ')
    || `Price ${price} is not within half an ATR of SMA20, SMA50 or the 20-bar range edge.`,
    'price at key level VWAP volume node');

  // --- 3. Regime fits the setup --------------------------------------------
  const regimeFits = candidate.regimeFit === 'high'
    || (family === 'Breakout' && regime.highVolatility);
  add('regime_fit', 'Regime fits setup', regimeFits,
    `Regime "${regime.label || '—'}"; candidate regime-fit = ${candidate.regimeFit || 'n/a'}.`,
    'gamma regime fits the setup fade momentum');

  // --- 4. Internals confirm -------------------------------------------------
  const internalsConfirm = internals.bias === 'bullish' && internals.confirming;
  add('internals', 'NQ and ES agree', internalsConfirm,
    internals.breadthLabel || 'No index data.',
    'internals ADD VOLD TICK confirm the move breadth');

  // --- 5. Within / breaking expected move ----------------------------------
  const withinEM = Math.abs(lastMove) <= atrPts;
  const breakingEM = lastMove >= atrPts * 0.8;
  const emPass = isMomentum ? breakingEM : withinEM;
  add('expected_move', 'Within/breaking expected move', emPass,
    `Last bar moved ${pts(lastMove)}; a normal bar moves ${pts(atrPts)} (ATR). `
    + `${isMomentum ? 'Trend and breakout want expansion' : 'Mean-reversion wants a normal bar'}.`,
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
    `Stop ${risk.atrStopMultiple} × ATR, target ${risk.atrTakeProfitMultiple} × ATR: ${rr.toFixed(1)} to 1.`,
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
