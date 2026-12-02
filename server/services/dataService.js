// =============================================================================
//  dataService.js — Fetches REAL historical OHLCV data from free, key-free
//  sources, with a clearly-labelled SYNTHETIC fallback.
//
//   - Equities / ETFs  -> Yahoo Finance chart API
//   - Crypto           -> Binance public klines (data-api.binance.vision)
//   - Any failure      -> deterministic synthetic OHLCV, dataSource:'synthetic'
//
//  Every result carries `dataSource: 'yahoo' | 'binance' | 'synthetic'` so the
//  UI can show an honest badge. Results are cached (see cache.js).
// =============================================================================
import { config, UNIVERSE } from '../config.js';
import { cacheGet, cacheSet } from './cache.js';
import { audit } from '../store/audit.js';

const DEFAULT_TIMEOUT_MS = 12000;

/** fetch with a timeout so a hung source can't stall the pipeline. */
async function fetchWithTimeout(url, opts = {}, timeout = DEFAULT_TIMEOUT_MS) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeout);
  try {
    return await fetch(url, { ...opts, signal: ctrl.signal });
  } finally {
    clearTimeout(t);
  }
}

/** Normalize one bar. */
function bar(t, o, h, l, c, v) {
  return { t, open: +o, high: +h, low: +l, close: +c, volume: +v };
}

// ---------------------------------------------------------------------------
//  Yahoo Finance (stocks / ETFs). No key required.
// ---------------------------------------------------------------------------
async function fetchYahoo(symbol, interval, range) {
  const url = `${config.yahooBaseUrl}/v8/finance/chart/${encodeURIComponent(symbol)}?interval=${interval}&range=${range}`;
  const res = await fetchWithTimeout(url, {
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; AITradingLab/1.0)' },
  });
  if (!res.ok) throw new Error(`Yahoo HTTP ${res.status}`);
  const json = await res.json();
  const r = json?.chart?.result?.[0];
  if (!r || !r.timestamp) throw new Error('Yahoo: empty result');
  const q = r.indicators.quote[0];
  const bars = [];
  for (let i = 0; i < r.timestamp.length; i++) {
    const o = q.open[i], h = q.high[i], l = q.low[i], c = q.close[i], v = q.volume[i];
    if ([o, h, l, c].some((x) => x == null)) continue;
    bars.push(bar(r.timestamp[i] * 1000, o, h, l, c, v ?? 0));
  }
  if (bars.length < 30) throw new Error('Yahoo: too few bars');
  return bars;
}

// ---------------------------------------------------------------------------
//  Binance public klines (crypto). No key required.
// ---------------------------------------------------------------------------
async function fetchBinance(symbol, interval, limit) {
  const url = `${config.binanceBaseUrl}/api/v3/klines?symbol=${encodeURIComponent(symbol)}&interval=${interval}&limit=${limit}`;
  const res = await fetchWithTimeout(url);
  if (!res.ok) throw new Error(`Binance HTTP ${res.status}`);
  const json = await res.json();
  if (!Array.isArray(json)) throw new Error(`Binance: ${json?.msg || 'bad payload'}`);
  const bars = json.map((k) => bar(k[0], k[1], k[2], k[3], k[4], k[5]));
  if (bars.length < 30) throw new Error('Binance: too few bars');
  return bars;
}

// ---------------------------------------------------------------------------
//  Synthetic fallback — deterministic per symbol so it's reproducible, and
//  OBVIOUSLY synthetic (geometric random walk with mild drift + volatility).
// ---------------------------------------------------------------------------
function seededRng(seedStr) {
  // Mulberry32 seeded from a string hash — small, deterministic PRNG.
  let h = 1779033703 ^ seedStr.length;
  for (let i = 0; i < seedStr.length; i++) {
    h = Math.imul(h ^ seedStr.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  let a = h >>> 0;
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function synthBars(symbol, n = 400, intervalMs = 86400000) {
  const rng = seededRng(`synthetic:${symbol}`);
  const start = Date.now() - n * intervalMs;
  let price = 100 + rng() * 100;
  const drift = 0.0003;
  const vol = 0.02;
  const bars = [];
  for (let i = 0; i < n; i++) {
    const shock = (rng() - 0.5) * 2;
    const ret = drift + vol * shock;
    const open = price;
    const close = Math.max(1, open * (1 + ret));
    const high = Math.max(open, close) * (1 + rng() * 0.01);
    const low = Math.min(open, close) * (1 - rng() * 0.01);
    const volume = Math.round(1e6 * (0.5 + rng()));
    bars.push(bar(start + i * intervalMs, open, high, low, close, volume));
    price = close;
  }
  return bars;
}

/**
 * Public: get OHLCV for a symbol. Returns a normalized payload with an honest
 * dataSource label. Tries the real source, falls back to synthetic on any error.
 *
 * @param {string} symbol
 * @param {'daily'|'hourly'} [timeframe]
 */
export async function getOHLCV(symbol, timeframe = 'daily') {
  const meta = UNIVERSE.find((u) => u.symbol === symbol) || {
    symbol, label: symbol, kind: 'unknown', source: symbol.endsWith('USDT') ? 'binance' : 'yahoo',
  };

  const cacheKey = `ohlcv:${symbol}:${timeframe}`;
  const cached = await cacheGet(cacheKey);
  if (cached) return cached;

  let bars = null;
  let dataSource = 'synthetic';
  let note = null;

  try {
    if (meta.source === 'binance') {
      const interval = timeframe === 'hourly' ? '1h' : '1d';
      bars = await fetchBinance(symbol, interval, 500);
      dataSource = 'binance';
    } else {
      const interval = timeframe === 'hourly' ? '1h' : '1d';
      const range = timeframe === 'hourly' ? '60d' : '2y';
      bars = await fetchYahoo(symbol, interval, range);
      dataSource = 'yahoo';
    }
  } catch (err) {
    note = `Live source failed (${err.message}); using clearly-labelled SYNTHETIC data.`;
    bars = synthBars(symbol, timeframe === 'hourly' ? 500 : 400,
      timeframe === 'hourly' ? 3600000 : 86400000);
    dataSource = 'synthetic';
  }

  const payload = {
    symbol,
    label: meta.label,
    kind: meta.kind,
    timeframe,
    dataSource,     // 'yahoo' | 'binance' | 'synthetic'  <-- honesty field
    note,
    fetchedAt: new Date().toISOString(),
    bars,
  };

  audit('data', `Fetched ${bars.length} ${timeframe} bars for ${symbol}`, {
    symbol, timeframe, dataSource, bars: bars.length,
  });

  // Only cache REAL data long-term; synthetic is cheap to regenerate but we
  // still cache briefly to keep a single run consistent.
  await cacheSet(cacheKey, payload);
  return payload;
}

export { UNIVERSE };
