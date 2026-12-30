// =============================================================================
//  Agent 1 — Market Data Analysis
//  Summarizes price action, volume, returns and recent trend from the fetched
//  OHLCV series. Deterministic & explainable (no LLM).
// =============================================================================
import { simpleReturns } from '../services/indicators.js';
import { SOURCES } from '../services/tradingview.js';

export const meta = { id: 'market_data', name: 'Market Data Analysis', emoji: '📈' };

export function run(ctx) {
  const { bars, data } = ctx;
  const closes = bars.map((b) => b.close);
  const vols = bars.map((b) => b.volume);
  const rets = simpleReturns(closes);

  const last = closes[closes.length - 1];
  const first = closes[0];
  const totalChangePct = (last / first - 1) * 100;
  const ret20 = closes.length > 20 ? (last / closes[closes.length - 21] - 1) * 100 : null;
  const avgVol = vols.reduce((a, b) => a + b, 0) / vols.length;
  const recentVol = vols.slice(-20).reduce((a, b) => a + b, 0) / Math.min(20, vols.length);
  const barVolPct =
    Math.sqrt(rets.slice(1).reduce((a, r) => a + r * r, 0) / (rets.length - 1)) * 100;

  const outputs = {
    bars: bars.length,
    lastPrice: +last.toFixed(2),
    periodReturnPct: +totalChangePct.toFixed(2),
    return20Pct: ret20 == null ? null : +ret20.toFixed(2),
    barVolatilityPct: +barVolPct.toFixed(3),
    avgVolume: Math.round(avgVol),
    recentVolumeVsAvg: +(recentVol / avgVol).toFixed(2),
    dataSource: data.dataSource,
  };

  const trendWord = ret20 > 0 ? 'higher' : ret20 < 0 ? 'lower' : 'flat';
  const reasoning =
    `Over ${bars.length} ${ctx.timeframe} bars, ${ctx.symbol} moved ${totalChangePct.toFixed(2)}% ` +
    `and is ${trendWord} than 20 bars ago, with about ${barVolPct.toFixed(3)}% movement per bar. ` +
    `Recent volume is ${(recentVol / avgVol).toFixed(2)}× its average. ` +
    `Prices: ${SOURCES[data.dataSource] || 'price feed'} (${data.feedState}).`;

  return {
    ...meta,
    status: 'done',
    inputs: { symbol: ctx.symbol, timeframe: ctx.timeframe, bars: bars.length },
    outputs,
    reasoning,
  };
}
