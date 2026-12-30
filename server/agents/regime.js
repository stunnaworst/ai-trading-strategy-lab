// =============================================================================
//  Agent 6 — Market Regime Detection
//  Classifies the current regime on two axes:
//    - Trend vs Range   (how far SMA50 moved over 20 bars, measured in ATRs)
//    - High vs Low Vol   (ATR now against its own median over the loaded bars)
//  Both are relative to the market's own movement, so they mean the same thing on
//  1-, 5- and 15-minute bars.
//  Fully explainable from the computed indicators.
// =============================================================================
export const meta = { id: 'regime', name: 'Market Regime Detection', emoji: '🧭' };

export function run(ctx) {
  const { bars } = ctx;
  const ind = ctx.indicators;
  const closes = bars.map((b) => b.close);
  const lastIdx = closes.length - 1;
  const price = closes[lastIdx];

  // Trend: how far SMA50 moved over the last 20 bars.
  const sma50 = ind.sma50;
  let slopePct = 0;
  let slopeAtr = 0;
  const atrNow = ind.atrValue || 0;
  const back = 20;
  if (sma50[lastIdx] != null && sma50[lastIdx - back] != null) {
    slopePct = ((sma50[lastIdx] - sma50[lastIdx - back]) / sma50[lastIdx - back]) * 100;
    if (atrNow) slopeAtr = (sma50[lastIdx] - sma50[lastIdx - back]) / atrNow;
  }
  const trending = Math.abs(slopeAtr) > 1.5; // SMA50 moved more than 1.5 ATR in 20 bars
  const trendDir = slopePct > 0 ? 'up' : 'down';

  // Volatility: ATR now against its median.
  const atrPct = ind.latest.atr14 != null ? (ind.latest.atr14 / price) * 100 : 0;
  const sorted = ind.atr14.filter((v) => v != null).sort((a, b) => a - b);
  const medianAtr = sorted[Math.floor(sorted.length / 2)] || atrNow;
  const atrVsMedian = medianAtr ? atrNow / medianAtr : 1;
  const highVol = atrVsMedian > 1.25;

  const regimeLabel =
    `${trending ? `Trending ${trendDir}` : 'Range-bound'} · ${highVol ? 'High' : 'Low'} volatility`;

  const regime = {
    trending,
    trendDirection: trendDir,
    slopePct: +slopePct.toFixed(3),
    slopeAtr: +slopeAtr.toFixed(2),
    atrPct: +atrPct.toFixed(3),
    atrVsMedian: +atrVsMedian.toFixed(2),
    highVolatility: highVol,
    label: regimeLabel,
  };
  ctx.regime = regime;

  const reasoning =
    `SMA50 moved ${slopeAtr.toFixed(1)} ATR over the last ${back} bars → ` +
    `${trending ? `a ${trendDir}trend` : 'no clear trend (range)'}. ` +
    `ATR is ${atrVsMedian.toFixed(2)}× its median → ${highVol ? 'HIGH' : 'LOW'} volatility. ` +
    `Trend strategies suit trending regimes; mean-reversion suits ranges.`;

  return {
    ...meta,
    status: 'done',
    inputs: { slopeLookback: back },
    outputs: regime,
    reasoning,
  };
}
