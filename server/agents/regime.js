// =============================================================================
//  Agent 6 — Market Regime Detection
//  Classifies the current regime on two axes:
//    - Trend vs Range   (from the slope of SMA50 + price/SMA alignment)
//    - High vs Low Vol   (from ATR relative to price)
//  Fully explainable from the computed indicators.
// =============================================================================
export const meta = { id: 'regime', name: 'Market Regime Detection', emoji: '🧭' };

export function run(ctx) {
  const { bars } = ctx;
  const ind = ctx.indicators;
  const closes = bars.map((b) => b.close);
  const lastIdx = closes.length - 1;
  const price = closes[lastIdx];

  // Trend: slope of SMA50 over the last ~20 bars, normalized by price.
  const sma50 = ind.sma50;
  let slopePct = 0;
  const back = 20;
  if (sma50[lastIdx] != null && sma50[lastIdx - back] != null) {
    slopePct = ((sma50[lastIdx] - sma50[lastIdx - back]) / sma50[lastIdx - back]) * 100;
  }
  const trending = Math.abs(slopePct) > 2; // >2% slope over 20 bars = trend
  const trendDir = slopePct > 0 ? 'up' : 'down';

  // Volatility: ATR as a % of price vs a rough threshold.
  const atrPct = ind.latest.atr14 != null ? (ind.latest.atr14 / price) * 100 : 0;
  const highVol = atrPct > (ctx.data.kind === 'crypto' ? 4 : 2);

  const regimeLabel =
    `${trending ? `Trending ${trendDir}` : 'Range-bound'} · ${highVol ? 'High' : 'Low'} volatility`;

  const regime = {
    trending,
    trendDirection: trendDir,
    slopePct: +slopePct.toFixed(2),
    atrPct: +atrPct.toFixed(2),
    highVolatility: highVol,
    label: regimeLabel,
  };
  ctx.regime = regime;

  const reasoning =
    `SMA50 slope is ${slopePct.toFixed(2)}% over the last ${back} bars → ` +
    `${trending ? `a ${trendDir}trend` : 'no clear trend (range)'}. ` +
    `ATR is ${atrPct.toFixed(2)}% of price → ${highVol ? 'HIGH' : 'LOW'} volatility. ` +
    `Trend strategies suit trending regimes; mean-reversion suits ranges.`;

  return {
    ...meta,
    status: 'done',
    inputs: { slopeLookback: back },
    outputs: regime,
    reasoning,
  };
}
