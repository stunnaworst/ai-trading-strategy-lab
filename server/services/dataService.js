// =============================================================================
//  dataService.js — Provides historical OHLCV bars for strategy/backtest.
//
//  >>> NO LIVE PRICE FEED IS CONFIGURED. <<<
//  Yahoo Finance was removed per explicit user directive ("stop using yahoo
//  completely"). There is NO streaming/live OHLCV feed wired.
//
//  TWO data sources, never mixed and always labelled:
//    1. REAL historical bars uploaded by the user as CSV (ES/NQ/MES/MNQ etc.),
//       stored in historical_bars. When bars exist for the requested
//       (symbol, timeframe) they are returned verbatim with
//       dataSource:'historical_csv'. Nothing is synthesized on top.
//    2. SYNTHETIC fallback — deterministic per-symbol bars, returned ONLY when no
//       real CSV exists for that symbol/timeframe, with dataSource:'synthetic'.
//
//  We fabricate nothing and never present synthetic bars as real. The result's
//  `dataSource` field drives the honest badge in the UI. Results are cached
//  briefly (see cache.js); the cache key encodes the real-bar count so a new
//  upload automatically invalidates a stale synthetic entry.
// =============================================================================
import { UNIVERSE } from '../config.js';
import { cacheGet, cacheSet } from './cache.js';
import { audit } from '../store/audit.js';
import { loadHistoricalBars, countHistoricalBars } from '../store/db.js';

/** Normalize one bar. */
function bar(t, o, h, l, c, v) {
  return { t, open: +o, high: +h, low: +l, close: +c, volume: +v };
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
    symbol, label: symbol, kind: 'unknown', source: 'none',
  };

  // --- Prefer REAL user-uploaded history (CSV loader) when it exists. --------
  //     countHistoricalBars is a cheap COUNT; we fold it into the cache key so a
  //     fresh upload (which changes the count) automatically invalidates any
  //     previously cached synthetic payload — no stale synthetic after upload.
  let realCount = 0;
  try { realCount = countHistoricalBars(symbol, timeframe); } catch { realCount = 0; }

  const cacheKey = `ohlcv:${symbol}:${timeframe}:${realCount > 0 ? 'real' + realCount : 'syn'}`;
  const cached = await cacheGet(cacheKey);
  if (cached) return cached;

  let payload;
  if (realCount > 0) {
    // REAL bars — exactly what the user uploaded, nothing synthesized.
    const bars = loadHistoricalBars(symbol, timeframe);
    const sources = [...new Set(bars.map((b) => b.source).filter(Boolean))];
    payload = {
      symbol,
      label: meta.label,
      kind: meta.kind,
      timeframe,
      dataSource: 'historical_csv',   // <-- honesty field: REAL user-supplied data
      note: 'REAL historical bars loaded from a user-uploaded CSV '
        + `(${bars.length} bars${sources.length ? `, source: ${sources.join(', ')}` : ''}). `
        + 'These are actual market prices the user provided — not synthetic.',
      sources,
      fetchedAt: new Date().toISOString(),
      bars: bars.map((b) => bar(b.t, b.open, b.high, b.low, b.close, b.volume ?? 0)),
    };
    audit('data', `Served ${bars.length} REAL ${timeframe} bars for ${symbol} (historical_csv)`, {
      symbol, timeframe, dataSource: 'historical_csv', bars: bars.length, sources,
    });
  } else {
    // No real bars for this symbol/timeframe. Return deterministic SYNTHETIC bars,
    // clearly labelled — nothing is fabricated as real.
    const bars = synthBars(symbol, timeframe === 'hourly' ? 500 : 400,
      timeframe === 'hourly' ? 3600000 : 86400000);
    payload = {
      symbol,
      label: meta.label,
      kind: meta.kind,
      timeframe,
      dataSource: 'synthetic',   // <-- honesty field
      note: 'No real price feed configured and no historical CSV uploaded for this '
        + 'symbol/timeframe. Bars are deterministic SYNTHETIC data for demonstration '
        + 'only — NOT real market prices. Upload a CSV via /api/historical/upload to '
        + 'use real bars.',
      fetchedAt: new Date().toISOString(),
      bars,
    };
    audit('data', `Fetched ${bars.length} ${timeframe} SYNTHETIC bars for ${symbol}`, {
      symbol, timeframe, dataSource: 'synthetic', bars: bars.length,
    });
  }

  // Cache briefly to keep a single run consistent (key encodes real-vs-synthetic).
  await cacheSet(cacheKey, payload);
  return payload;
}

export { UNIVERSE };
