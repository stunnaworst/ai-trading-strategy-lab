// =============================================================================
//  strategies.js — Strategy library. Each strategy is a small, readable object:
//    { id, name, family, defaultParams, describe(), signals(bars,p) }
//
//  signals() returns an array aligned to bars where each element is a desired
//  POSITION for the NEXT bar: 1 = long, 0 = flat. (Long/flat only for now;
//  shorting can be added later.) Demo orders fill on the NEXT bar received.
// =============================================================================
import { sma, ema, rsi, macd, bollinger, donchian } from './indicators.js';

const closesOf = (bars) => bars.map((b) => b.close);

export const STRATEGIES = {
  sma_cross: {
    id: 'sma_cross',
    name: 'SMA Crossover',
    family: 'Trend',
    // C7 — NASDAQ/NQ setup mapping (KB 07). These are simplified
    // versions of the listed intraday setups.
    setupLabel: 'trend',
    nqSetup: 'Trend continuation (simplified 9/20 EMA pullback)',
    defaultParams: { fast: 20, slow: 50 },
    bestRegime: 'Trending',
    worstRegime: 'Choppy range',
    describe: (p) =>
      `Go long when the ${p.fast}-period SMA is above the ${p.slow}-period SMA (uptrend), flat otherwise. A classic trend-follower.`,
    why: 'Trend-following captures sustained directional moves; the moving-average filter keeps you out of obvious downtrends.',
    signals: (bars, p) => {
      const c = closesOf(bars);
      const f = sma(c, p.fast), s = sma(c, p.slow);
      return c.map((_, i) => (f[i] != null && s[i] != null && f[i] > s[i] ? 1 : 0));
    },
  },

  ema_cross: {
    id: 'ema_cross',
    name: 'EMA Crossover',
    family: 'Trend',
    setupLabel: 'trend',
    nqSetup: 'Pullback to the 9/20 EMA on a trend day (KB setup #3)',
    defaultParams: { fast: 12, slow: 26 },
    bestRegime: 'Trending',
    worstRegime: 'Choppy range',
    describe: (p) =>
      `Go long when the ${p.fast}-period EMA crosses above the ${p.slow}-period EMA. EMAs react faster than SMAs.`,
    why: 'Exponential averaging reacts faster to new trends than simple averages, entering moves slightly earlier.',
    signals: (bars, p) => {
      const c = closesOf(bars);
      const f = ema(c, p.fast), s = ema(c, p.slow);
      return c.map((_, i) => (f[i] != null && s[i] != null && f[i] > s[i] ? 1 : 0));
    },
  },

  rsi_meanrev: {
    id: 'rsi_meanrev',
    name: 'RSI Mean-Reversion',
    family: 'Mean-Reversion',
    setupLabel: 'range',
    nqSetup: 'Mean reversion to VWAP/POC (KB setup #6) — best in positive-gamma ranges',
    defaultParams: { period: 14, buyBelow: 30, sellAbove: 55 },
    bestRegime: 'Range / low-trend',
    worstRegime: 'Strong trend',
    describe: (p) =>
      `Buy when RSI(${p.period}) drops below ${p.buyBelow} (oversold); exit when RSI rises above ${p.sellAbove}.`,
    why: 'In range-bound markets, extreme readings tend to snap back toward the mean, so buying oversold dips can pay.',
    signals: (bars, p) => {
      const c = closesOf(bars);
      const r = rsi(c, p.period);
      const out = new Array(c.length).fill(0);
      let pos = 0;
      for (let i = 0; i < c.length; i++) {
        if (r[i] == null) { out[i] = 0; continue; }
        if (pos === 0 && r[i] < p.buyBelow) pos = 1;
        else if (pos === 1 && r[i] > p.sellAbove) pos = 0;
        out[i] = pos;
      }
      return out;
    },
  },

  donchian_breakout: {
    id: 'donchian_breakout',
    name: 'Donchian Breakout',
    family: 'Breakout',
    setupLabel: 'breakout',
    nqSetup: 'Opening-range / range breakout (ORB proxy, KB setup #1) with trend alignment',
    defaultParams: { entry: 20, exit: 10 },
    bestRegime: 'Trending / expansion',
    worstRegime: 'Choppy range',
    describe: (p) =>
      `Go long on a breakout above the ${p.entry}-bar high; exit on a break below the ${p.exit}-bar low. (Turtle-style.)`,
    why: 'Breakouts above recent highs often mark the start of expansion moves; trailing the exit lets winners run.',
    signals: (bars, p) => {
      const hi = donchian(bars, p.entry).upper;
      const lo = donchian(bars, p.exit).lower;
      const out = new Array(bars.length).fill(0);
      let pos = 0;
      for (let i = 1; i < bars.length; i++) {
        if (hi[i - 1] != null && bars[i].close > hi[i - 1]) pos = 1;
        else if (lo[i - 1] != null && bars[i].close < lo[i - 1]) pos = 0;
        out[i] = pos;
      }
      return out;
    },
  },

  macd_trend: {
    id: 'macd_trend',
    name: 'MACD Trend',
    family: 'Trend',
    setupLabel: 'trend',
    nqSetup: 'Trend continuation / momentum (KB setup #7) — negative-gamma momentum proxy',
    defaultParams: { fast: 12, slow: 26, signal: 9 },
    bestRegime: 'Trending',
    worstRegime: 'Choppy range',
    describe: (p) =>
      `Go long when the MACD line (${p.fast}/${p.slow}) is above its ${p.signal}-period signal line.`,
    why: 'MACD blends trend and momentum; staying long while MACD leads its signal keeps you aligned with momentum.',
    signals: (bars, p) => {
      const c = closesOf(bars);
      const m = macd(c, p.fast, p.slow, p.signal);
      return c.map((_, i) =>
        m.macd[i] != null && m.signal[i] != null && m.macd[i] > m.signal[i] ? 1 : 0
      );
    },
  },

  bollinger_revert: {
    id: 'bollinger_revert',
    name: 'Bollinger Reversion',
    family: 'Mean-Reversion',
    setupLabel: 'range',
    nqSetup: 'Failed-breakout fade / mean reversion (KB setups #5 & #6)',
    defaultParams: { period: 20, mult: 2 },
    bestRegime: 'Range / low-trend',
    worstRegime: 'Strong trend',
    describe: (p) =>
      `Buy when price closes below the lower Bollinger band (${p.period}, ${p.mult}σ); exit at the middle band.`,
    why: 'Prices stretched below the lower band are statistically extended; reversion to the moving-average mean is common in ranges.',
    signals: (bars, p) => {
      const c = closesOf(bars);
      const bb = bollinger(c, p.period, p.mult);
      const out = new Array(c.length).fill(0);
      let pos = 0;
      for (let i = 0; i < c.length; i++) {
        if (bb.lower[i] == null) { out[i] = 0; continue; }
        if (pos === 0 && c[i] < bb.lower[i]) pos = 1;
        else if (pos === 1 && c[i] >= bb.middle[i]) pos = 0;
        out[i] = pos;
      }
      return out;
    },
  },
};

export function listStrategies() {
  return Object.values(STRATEGIES).map((s) => ({
    id: s.id, name: s.name, family: s.family,
    defaultParams: s.defaultParams, bestRegime: s.bestRegime, worstRegime: s.worstRegime,
  }));
}
