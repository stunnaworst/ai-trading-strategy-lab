// =============================================================================
//  Agent 4 — Technical Indicators
//  Computes SMA/EMA/RSI/MACD/ATR/Bollinger on the series and exposes the latest
//  values plus full arrays (for charting). Pure functions from indicators.js.
// =============================================================================
import { sma, ema, rsi, macd, atr, bollinger } from '../services/indicators.js';

export const meta = { id: 'indicators', name: 'Technical Indicators', emoji: '📐' };

export function run(ctx) {
  const { bars } = ctx;
  const closes = bars.map((b) => b.close);

  const sma20 = sma(closes, 20);
  const sma50 = sma(closes, 50);
  const ema12 = ema(closes, 12);
  const ema26 = ema(closes, 26);
  const rsi14 = rsi(closes, 14);
  const macdObj = macd(closes, 12, 26, 9);
  const atr14 = atr(bars, 14);
  const bb = bollinger(closes, 20, 2);

  const lastIdx = closes.length - 1;
  const latest = {
    price: +closes[lastIdx].toFixed(2),
    sma20: round(sma20[lastIdx]),
    sma50: round(sma50[lastIdx]),
    ema12: round(ema12[lastIdx]),
    ema26: round(ema26[lastIdx]),
    rsi14: round(rsi14[lastIdx]),
    macd: round(macdObj.macd[lastIdx]),
    macdSignal: round(macdObj.signal[lastIdx]),
    atr14: round(atr14[lastIdx]),
    bbUpper: round(bb.upper[lastIdx]),
    bbLower: round(bb.lower[lastIdx]),
  };

  // Expose arrays for the charts (kept on ctx, not necessarily all sent to UI).
  ctx.indicators = { sma20, sma50, ema12, ema26, rsi14, macd: macdObj, atr14, bb, latest, atrValue: atr14[lastIdx] };

  const rsiState = latest.rsi14 > 70 ? 'overbought' : latest.rsi14 < 30 ? 'oversold' : 'neutral';
  const macdState = latest.macd > latest.macdSignal ? 'bullish (MACD>signal)' : 'bearish (MACD<signal)';
  const reasoning =
    `Latest indicators — RSI(14)=${latest.rsi14} (${rsiState}); MACD is ${macdState}; ` +
    `price ${latest.price} vs SMA20 ${latest.sma20} / SMA50 ${latest.sma50}; ATR(14)=${latest.atr14} ` +
    `(used by the risk engine for stop sizing).`;

  return {
    ...meta,
    status: 'done',
    inputs: { bars: bars.length },
    outputs: latest,
    reasoning,
  };
}

function round(v) { return v == null ? null : +Number(v).toFixed(2); }
