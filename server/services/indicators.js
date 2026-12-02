// =============================================================================
//  indicators.js — Pure, dependency-free technical-indicator functions.
//  Each takes a numeric array (or OHLCV bars) and returns an aligned array
//  (same length; leading warmup values are null). Kept pure & commented so a
//  solo JS dev can read, verify, and extend them.
// =============================================================================

/** Simple Moving Average. */
export function sma(values, period) {
  const out = new Array(values.length).fill(null);
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= period) sum -= values[i - period];
    if (i >= period - 1) out[i] = sum / period;
  }
  return out;
}

/** Exponential Moving Average. */
export function ema(values, period) {
  const out = new Array(values.length).fill(null);
  const k = 2 / (period + 1);
  let prev = null;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (prev === null) {
      // seed with SMA of first `period` values
      if (i >= period - 1) {
        let s = 0;
        for (let j = i - period + 1; j <= i; j++) s += values[j];
        prev = s / period;
        out[i] = prev;
      }
    } else {
      prev = v * k + prev * (1 - k);
      out[i] = prev;
    }
  }
  return out;
}

/** Relative Strength Index (Wilder's smoothing). */
export function rsi(values, period = 14) {
  const out = new Array(values.length).fill(null);
  let avgGain = 0, avgLoss = 0;
  for (let i = 1; i < values.length; i++) {
    const change = values[i] - values[i - 1];
    const gain = Math.max(change, 0);
    const loss = Math.max(-change, 0);
    if (i <= period) {
      avgGain += gain;
      avgLoss += loss;
      if (i === period) {
        avgGain /= period;
        avgLoss /= period;
        const rs = avgLoss === 0 ? 100 : avgGain / avgLoss;
        out[i] = 100 - 100 / (1 + rs);
      }
    } else {
      avgGain = (avgGain * (period - 1) + gain) / period;
      avgLoss = (avgLoss * (period - 1) + loss) / period;
      const rs = avgLoss === 0 ? 100 : avgGain / avgLoss;
      out[i] = 100 - 100 / (1 + rs);
    }
  }
  return out;
}

/** MACD: returns {macd, signal, histogram} arrays. */
export function macd(values, fast = 12, slow = 26, signalPeriod = 9) {
  const emaFast = ema(values, fast);
  const emaSlow = ema(values, slow);
  const macdLine = values.map((_, i) =>
    emaFast[i] != null && emaSlow[i] != null ? emaFast[i] - emaSlow[i] : null
  );
  // signal = EMA of the macdLine (ignoring nulls via compacting)
  const compact = macdLine.map((v) => (v == null ? 0 : v));
  const sig = ema(compact, signalPeriod).map((v, i) => (macdLine[i] == null ? null : v));
  const hist = macdLine.map((v, i) => (v != null && sig[i] != null ? v - sig[i] : null));
  return { macd: macdLine, signal: sig, histogram: hist };
}

/** Average True Range (Wilder). bars = [{high,low,close}]. */
export function atr(bars, period = 14) {
  const out = new Array(bars.length).fill(null);
  const trs = new Array(bars.length).fill(null);
  for (let i = 0; i < bars.length; i++) {
    if (i === 0) { trs[i] = bars[i].high - bars[i].low; continue; }
    const h = bars[i].high, l = bars[i].low, pc = bars[i - 1].close;
    trs[i] = Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc));
  }
  let prev = null;
  for (let i = 1; i < bars.length; i++) {
    if (i < period) continue;
    if (prev === null) {
      let s = 0;
      for (let j = 1; j <= period; j++) s += trs[j];
      prev = s / period;
    } else {
      prev = (prev * (period - 1) + trs[i]) / period;
    }
    out[i] = prev;
  }
  return out;
}

/** Bollinger Bands: returns {middle, upper, lower}. */
export function bollinger(values, period = 20, mult = 2) {
  const mid = sma(values, period);
  const upper = new Array(values.length).fill(null);
  const lower = new Array(values.length).fill(null);
  for (let i = period - 1; i < values.length; i++) {
    let sum = 0;
    for (let j = i - period + 1; j <= i; j++) sum += (values[j] - mid[i]) ** 2;
    const sd = Math.sqrt(sum / period);
    upper[i] = mid[i] + mult * sd;
    lower[i] = mid[i] - mult * sd;
  }
  return { middle: mid, upper, lower };
}

/** Donchian channel (highest high / lowest low over period), for breakouts. */
export function donchian(bars, period = 20) {
  const upper = new Array(bars.length).fill(null);
  const lower = new Array(bars.length).fill(null);
  for (let i = period - 1; i < bars.length; i++) {
    let hi = -Infinity, lo = Infinity;
    for (let j = i - period + 1; j <= i; j++) {
      hi = Math.max(hi, bars[j].high);
      lo = Math.min(lo, bars[j].low);
    }
    upper[i] = hi;
    lower[i] = lo;
  }
  return { upper, lower };
}

/** Rolling standard deviation of simple returns (annualization left to caller). */
export function rollingVol(returns, period = 20) {
  const out = new Array(returns.length).fill(null);
  for (let i = period - 1; i < returns.length; i++) {
    let mean = 0;
    for (let j = i - period + 1; j <= i; j++) mean += returns[j];
    mean /= period;
    let v = 0;
    for (let j = i - period + 1; j <= i; j++) v += (returns[j] - mean) ** 2;
    out[i] = Math.sqrt(v / period);
  }
  return out;
}

/** Simple period-over-period returns from a close series. */
export function simpleReturns(closes) {
  const out = [0];
  for (let i = 1; i < closes.length; i++) out.push(closes[i] / closes[i - 1] - 1);
  return out;
}
