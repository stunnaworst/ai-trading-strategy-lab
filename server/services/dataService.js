// =============================================================================
//  dataService.js — bars for analysis. ONE source: TradingView.
//
//  Returns finished 1m / 5m / 15m bars built from the 1-minute bars TradingView
//  sent. If there are none, the answer is an empty list with dataSource 'none'.
//  There is no synthetic fallback.
// =============================================================================
import { TRADINGVIEW } from '../config.js';
import { contractSpec } from './contracts.js';
import { minuteBars, aggregate, feedStatus } from './tradingview.js';

/**
 * @param {string} symbol  NQ | MNQ | ES | MES
 * @param {'1m'|'5m'|'15m'} [timeframe]
 */
export async function getOHLCV(symbol, timeframe = TRADINGVIEW.defaultTimeframe) {
  const spec = contractSpec(symbol);
  const minutes = TRADINGVIEW.timeframes[timeframe];
  const bars = spec && minutes ? aggregate(minuteBars(symbol), minutes) : [];
  const feed = spec ? feedStatus(symbol) : null;
  return {
    symbol,
    label: spec?.label || symbol,
    kind: 'future',
    timeframe,
    dataSource: bars.length ? 'tradingview' : 'none',
    feedState: feed?.state || 'none',
    note: feed?.note || 'No TradingView feed for this symbol.',
    fetchedAt: new Date().toISOString(),
    bars,
  };
}

/** Is there enough history for a run? Returns { ok, have, need, error }. */
export async function readiness(symbol, timeframe) {
  const { bars, feedState, note } = await getOHLCV(symbol, timeframe);
  const need = TRADINGVIEW.minBars;
  const have = bars.length;
  if (have >= need) return { ok: true, have, need };
  return {
    ok: false, have, need,
    error: feedState === 'waiting'
      ? 'Waiting for TradingView. Connect the alert first, then run the analysis.'
      : `Collecting TradingView history: ${have} of ${need} ${timeframe} bars so far. ${note}`,
  };
}
