// =============================================================================
//  internals.js — DEMO market-breadth/internals proxy for the CME index-futures
//  universe.
//
//  The KB (05_volatility_sentiment_breadth_flow.md) uses $ADD / $TICK / $VOLD to
//  judge trend-day vs range-day and to CONFIRM a price move. We don't have a
//  live internals feed in Phase 1, so we synthesize an HONEST PROXY from the
//  advance/decline + up/down volume of the four full-size CME index futures
//  (NQ/ES/YM/RTY — micros are skipped so a family isn't double-counted). This is
//  clearly labelled a DEMO proxy (only 4 instruments, daily SYNTHETIC bars) —
//  never presented as the real NYSE/NASDAQ internals.
//
//    $ADD proxy  = (advancers - decliners) scaled to the KB's +/-2000 range
//    $VOLD proxy = (up volume - down volume) scaled to the KB's +/-1bn range
//    $TICK proxy = net of names closing up vs down intraday, scaled to +/-1000
//
//  Cached briefly so the pipeline + watch loop don't re-fetch on every call.
// =============================================================================
import { UNIVERSE } from '../config.js';
import { getOHLCV } from './dataService.js';

let cache = null;
let cacheAt = 0;
const TTL_MS = 1000 * 60 * 5; // 5 min — breadth changes slowly on daily bars

// KB signal/strong thresholds (scaled to our proxy ranges).
const ADD_SIGNAL = 1000;  // KB: $ADD signal ~ +/-1000, strong ~ +/-2000
const VOLD_SIGNAL = 500;  // KB: $VOLD signal ~ +/-500M (we report in "M")
const TICK_SIGNAL = 600;  // KB: $TICK signal ~ +/-600, strong ~ +/-1000

/**
 * Compute a breadth snapshot across the CME index-futures universe.
 * Uses cached daily OHLCV (so it is cheap after the first call).
 */
export async function computeInternals({ force = false } = {}) {
  if (!force && cache && Date.now() - cacheAt < TTL_MS) return cache;

  // Full-size index futures only (skip micros so the same index isn't counted twice).
  const names = UNIVERSE.filter((u) => u.kind === 'future' && !u.micro).map((u) => u.symbol);
  let advancers = 0, decliners = 0;
  let upVol = 0, downVol = 0;
  let tickUp = 0, tickDown = 0;
  let realCount = 0, syntheticCount = 0;
  const perName = [];

  for (const sym of names) {
    try {
      const d = await getOHLCV(sym, 'daily');
      if (d.dataSource === 'synthetic') syntheticCount++; else realCount++;
      const bars = d.bars;
      const last = bars[bars.length - 1];
      const prev = bars[bars.length - 2] || last;
      const chgPct = ((last.close - prev.close) / prev.close) * 100;
      const up = last.close >= prev.close;
      if (up) { advancers++; upVol += last.volume; } else { decliners++; downVol += last.volume; }
      // Intraday direction proxy (close vs open) → $TICK-style net.
      if (last.close >= last.open) tickUp++; else tickDown++;
      perName.push({ symbol: sym, changePct: +chgPct.toFixed(2), up, dataSource: d.dataSource });
    } catch {
      /* skip a name that fails entirely */
    }
  }

  const total = Math.max(1, advancers + decliners);
  // Scale the small-sample net to the KB's familiar index ranges.
  const addProxy = Math.round(((advancers - decliners) / total) * 2000);
  const voldProxyM = Math.round((upVol - downVol) / 1e6); // in millions of shares
  const tickProxy = Math.round(((tickUp - tickDown) / Math.max(1, tickUp + tickDown)) * 1000);

  // Classify the day from the $ADD proxy (KB: strong one-way ADD = trend day).
  let breadthLabel = 'Mixed / range-like breadth';
  if (addProxy >= ADD_SIGNAL) breadthLabel = 'Broad risk-ON (trend-day breadth)';
  else if (addProxy <= -ADD_SIGNAL) breadthLabel = 'Broad risk-OFF (trend-day breadth)';
  else if (addProxy >= 400) breadthLabel = 'Mild bullish breadth';
  else if (addProxy <= -400) breadthLabel = 'Mild bearish breadth';

  const bias = addProxy > 0 ? 'bullish' : addProxy < 0 ? 'bearish' : 'neutral';

  cache = {
    dataSource: syntheticCount > realCount ? 'synthetic-proxy' : 'real-proxy',
    note: 'DEMO breadth proxy synthesized from the 4 full-size CME index futures '
      + '(NQ/ES/YM/RTY, daily SYNTHETIC bars), scaled to the KB $ADD/$VOLD/$TICK '
      + 'ranges. Not a live NYSE/NASDAQ internals feed.',
    advancers,
    decliners,
    addProxy,
    voldProxyM,
    tickProxy,
    bias,
    breadthLabel,
    // Is breadth CONFIRMING (above the KB signal threshold)?
    confirming: Math.abs(addProxy) >= ADD_SIGNAL * 0.5, // half-signal on small sample
    thresholds: { ADD_SIGNAL, VOLD_SIGNAL, TICK_SIGNAL },
    perName,
    computedAt: new Date().toISOString(),
  };
  cacheAt = Date.now();
  return cache;
}

/** Last computed snapshot without triggering a fetch (may be null). */
export function lastInternals() {
  return cache;
}
