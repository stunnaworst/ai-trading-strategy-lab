// =============================================================================
//  historicalCsv.js — REAL historical OHLCV loader (CSV) for ES / NQ / MES / MNQ
//  (and any other UNIVERSE symbol).
//
//  HONESTY / FAIL-CLOSED DESIGN:
//    - These are the ONLY bars in the lab that are REAL (user-supplied). They are
//      stored in historical_bars with data_source='historical_csv' and kept apart
//      from the synthetic generator, so the two can never be confused.
//    - Parsing FAILS CLOSED: if the header can't be mapped, or if ANY data row is
//      malformed (non-numeric, OHLC inconsistent, bad timestamp), the whole file
//      is REJECTED with the offending line numbers. Nothing partial is written.
//    - Nothing here is fabricated: we only persist exactly what the user uploads.
//
//  ACCEPTED FORMAT (header row required, case-insensitive, order-free):
//    time column  : one of  time | timestamp | date | datetime  (see parseTime)
//    price columns: open, high, low, close   (close may also be "last")
//    volume       : volume | vol   (OPTIONAL — stored null if absent)
//
//  TIMESTAMP FORMATS accepted (assumed UTC unless an explicit offset is present):
//    - epoch seconds (10 digits) or epoch milliseconds (13 digits)
//    - ISO 8601 (e.g. 2024-06-01T13:30:00Z or with offset)
//    - 'YYYY-MM-DD'                     -> treated as 00:00:00 UTC
//    - 'YYYY-MM-DD HH:MM[:SS]'          -> treated as UTC
//  The chosen interpretation is reported back so the caller can surface it.
// =============================================================================

import { UNIVERSE } from '../config.js';

// Symbols we explicitly support for historical upload. We ALLOW any UNIVERSE
// symbol, but these four are the documented targets per user directive.
export const PRIMARY_HISTORICAL_SYMBOLS = ['ES', 'NQ', 'MES', 'MNQ'];

const KNOWN_SYMBOLS = new Set(UNIVERSE.map((u) => u.symbol));
const VALID_TIMEFRAMES = new Set(['daily', 'hourly', 'minute']);

// Hard caps so a bad/huge upload can't exhaust memory.
export const MAX_CSV_BYTES = 25 * 1024 * 1024; // 25 MB
export const MAX_ROWS = 2_000_000;

/** Split a CSV line respecting simple double-quoted fields. */
function splitCsvLine(line) {
  const out = [];
  let cur = '';
  let inQ = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQ) {
      if (ch === '"') {
        if (line[i + 1] === '"') { cur += '"'; i++; } else { inQ = false; }
      } else cur += ch;
    } else if (ch === '"') {
      inQ = true;
    } else if (ch === ',') {
      out.push(cur); cur = '';
    } else cur += ch;
  }
  out.push(cur);
  return out.map((s) => s.trim());
}

/** Map flexible header names to canonical column indices. */
function mapHeader(cells) {
  const idx = { t: -1, open: -1, high: -1, low: -1, close: -1, volume: -1 };
  cells.forEach((raw, i) => {
    const h = raw.toLowerCase().replace(/[\s_]+/g, '');
    if (idx.t < 0 && ['time', 'timestamp', 'date', 'datetime'].includes(h)) idx.t = i;
    else if (idx.open < 0 && h === 'open') idx.open = i;
    else if (idx.high < 0 && h === 'high') idx.high = i;
    else if (idx.low < 0 && h === 'low') idx.low = i;
    else if (idx.close < 0 && (h === 'close' || h === 'last')) idx.close = i;
    else if (idx.volume < 0 && (h === 'volume' || h === 'vol')) idx.volume = i;
  });
  return idx;
}

/**
 * Parse a timestamp cell to epoch-ms (UTC). Returns { ms, assumedUTC } or null.
 */
export function parseTime(raw) {
  const s = String(raw).trim();
  if (!s) return null;

  // Pure integer -> epoch seconds (10 digits) or ms (13 digits).
  if (/^\d+$/.test(s)) {
    if (s.length === 13) return { ms: Number(s), assumedUTC: true };
    if (s.length === 10) return { ms: Number(s) * 1000, assumedUTC: true };
    // Other integer widths are ambiguous -> reject.
    return null;
  }

  // 'YYYY-MM-DD' only -> midnight UTC.
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (m) {
    const ms = Date.UTC(+m[1], +m[2] - 1, +m[3]);
    return Number.isNaN(ms) ? null : { ms, assumedUTC: true };
  }

  // 'YYYY-MM-DD HH:MM[:SS]' (space-separated, no offset) -> treat as UTC.
  m = s.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/);
  if (m) {
    const ms = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], m[6] ? +m[6] : 0);
    return Number.isNaN(ms) ? null : { ms, assumedUTC: true };
  }

  // Anything with an explicit offset / 'Z' / ISO -> let Date handle it (no assumption).
  const ms = Date.parse(s);
  if (!Number.isNaN(ms)) return { ms, assumedUTC: /[zZ]|[+-]\d{2}:?\d{2}$/.test(s) ? false : true };

  return null;
}

/**
 * Parse + validate a CSV buffer/string into clean bars. FAILS CLOSED.
 * @returns {{ ok:boolean, bars?:Array, errors?:string[], meta?:object }}
 */
export function parseHistoricalCsv(text, { symbol, timeframe } = {}) {
  const errors = [];
  const sym = String(symbol || '').trim().toUpperCase();
  const tf = String(timeframe || '').trim().toLowerCase();

  if (!sym) errors.push('Missing symbol.');
  else if (!KNOWN_SYMBOLS.has(sym)) {
    errors.push(`Unknown symbol "${sym}". Must be one of the UNIVERSE instruments `
      + `(${[...KNOWN_SYMBOLS].join(', ')}).`);
  }
  if (!tf) errors.push('Missing timeframe.');
  else if (!VALID_TIMEFRAMES.has(tf)) {
    errors.push(`Unknown timeframe "${tf}". Must be: ${[...VALID_TIMEFRAMES].join(', ')}.`);
  }
  if (errors.length) return { ok: false, errors };

  const raw = String(text).replace(/^\uFEFF/, ''); // strip BOM
  const lines = raw.split(/\r\n|\n|\r/).filter((l, i, arr) => !(i === arr.length - 1 && l === ''));
  if (lines.length < 2) {
    return { ok: false, errors: ['File has no data rows (need a header + at least one row).'] };
  }
  if (lines.length - 1 > MAX_ROWS) {
    return { ok: false, errors: [`Too many rows (${lines.length - 1} > ${MAX_ROWS}).`] };
  }

  const idx = mapHeader(splitCsvLine(lines[0]));
  const missing = ['t', 'open', 'high', 'low', 'close'].filter((k) => idx[k] < 0);
  if (missing.length) {
    return {
      ok: false,
      errors: [`Header is missing required column(s): ${missing.join(', ')}. `
        + `Expected a time column (time/timestamp/date/datetime) plus open, high, low, close `
        + `(close may be "last"); volume is optional.`],
    };
  }

  const bars = [];
  const seen = new Set();
  let assumedUTCany = false;
  const MAX_ERRORS = 50; // report up to this many bad lines, then stop listing

  // Collect up to MAX_ERRORS malformed-row messages; then suppress the rest.
  const pushErr = (msg) => {
    if (errors.length < MAX_ERRORS) errors.push(msg);
    else if (errors.length === MAX_ERRORS) errors.push('... (further errors suppressed)');
  };

  for (let i = 1; i < lines.length; i++) {
    if (lines[i].trim() === '') continue; // skip blank lines
    const cells = splitCsvLine(lines[i]);
    const lineNo = i + 1; // 1-based, header is line 1

    const tp = parseTime(cells[idx.t]);
    if (!tp) { pushErr(`line ${lineNo}: unparseable timestamp "${cells[idx.t] ?? ''}"`); continue; }
    if (tp.assumedUTC) assumedUTCany = true;

    const o = Number(cells[idx.open]);
    const h = Number(cells[idx.high]);
    const l = Number(cells[idx.low]);
    const c = Number(cells[idx.close]);
    const v = idx.volume >= 0 && cells[idx.volume] !== '' && cells[idx.volume] != null
      ? Number(cells[idx.volume]) : null;

    if (![o, h, l, c].every(Number.isFinite)) {
      pushErr(`line ${lineNo}: non-numeric OHLC (${cells[idx.open]},${cells[idx.high]},${cells[idx.low]},${cells[idx.close]})`);
      continue;
    }
    if (v != null && !Number.isFinite(v)) { pushErr(`line ${lineNo}: non-numeric volume "${cells[idx.volume]}"`); continue; }
    if (v != null && v < 0) { pushErr(`line ${lineNo}: negative volume`); continue; }
    if (o <= 0 || h <= 0 || l <= 0 || c <= 0) { pushErr(`line ${lineNo}: non-positive price`); continue; }
    if (h < l) { pushErr(`line ${lineNo}: high (${h}) < low (${l})`); continue; }
    if (h < Math.max(o, c) || l > Math.min(o, c)) {
      pushErr(`line ${lineNo}: OHLC inconsistent (high/low do not bound open/close)`);
      continue;
    }
    if (seen.has(tp.ms)) { pushErr(`line ${lineNo}: duplicate timestamp ${new Date(tp.ms).toISOString()}`); continue; }
    seen.add(tp.ms);

    bars.push({ t: tp.ms, open: o, high: h, low: l, close: c, volume: v });
  }

  if (errors.length) {
    return { ok: false, errors, meta: { symbol: sym, timeframe: tf, rejectedFile: true } };
  }
  if (!bars.length) {
    return { ok: false, errors: ['No valid data rows found.'] };
  }

  bars.sort((a, b) => a.t - b.t);
  return {
    ok: true,
    bars,
    meta: {
      symbol: sym,
      timeframe: tf,
      rows: bars.length,
      firstT: bars[0].t,
      lastT: bars[bars.length - 1].t,
      first: new Date(bars[0].t).toISOString(),
      last: new Date(bars[bars.length - 1].t).toISOString(),
      timeAssumption: assumedUTCany
        ? 'Timestamps without an explicit offset were interpreted as UTC.'
        : 'All timestamps carried an explicit offset/zone.',
      dataSource: 'historical_csv',
      label: 'REAL — user-supplied CSV',
    },
  };
}
