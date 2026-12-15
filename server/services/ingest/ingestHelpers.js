// =============================================================================
//  ingest/ingestHelpers.js — shared plumbing for the market-news ingestion
//  adapters (Layer 1 / Phase A). Deliberately dependency-free (no new npm
//  modules): a timeout-guarded fetch, a tiny on-disk cache, a minimal RSS/Atom
//  parser, and a stable id hash.
//
//  Every helper FAILS SOFT: on any error it returns null / [] rather than
//  throwing, so one bad source can never crash a cycle. Not financial advice.
// =============================================================================
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { CACHE_DIR, INGESTION } from '../../config.js';

// Ingestion caches live in their own sub-dir so they never collide with the
// OHLCV cache or the Forex Factory cache file.
const INGEST_CACHE_DIR = path.join(CACHE_DIR, 'ingestion');

/** sha1 hex of a string — used for item ids and raw-payload refs. */
export function sha1(str) {
  return crypto.createHash('sha1').update(String(str)).digest('hex');
}

/**
 * Timeout-guarded fetch returning the RAW TEXT body, or null on any failure
 * (non-2xx, timeout, network, abort). `secUa=true` sends the SEC contact-email
 * User-Agent the SEC fair-access policy requires.
 *
 * @returns {Promise<{text:string, status:number}|null>}
 */
export async function fetchText(url, { secUa = false, accept = '*/*', headers = {}, timeoutMs } = {}) {
  const ctrl = new AbortController();
  // Per-call override for slow-but-reachable hosts (e.g. GDELT often takes >10s);
  // defaults to the global INGESTION.fetchTimeoutMs.
  const t = setTimeout(() => ctrl.abort(), timeoutMs || INGESTION.fetchTimeoutMs);
  try {
    const res = await fetch(url, {
      headers: {
        'User-Agent': secUa ? INGESTION.secUserAgent : INGESTION.userAgent,
        Accept: accept,
        ...headers,
      },
      signal: ctrl.signal,
    });
    if (!res.ok) return null;             // caller marks the source down
    const text = await res.text();
    return { text, status: res.status };
  } catch {
    return null;                          // timeout / network / abort → down
  } finally {
    clearTimeout(t);
  }
}

/** Convenience: fetch + JSON.parse. Returns the parsed value or null. */
export async function fetchJson(url, opts = {}) {
  const r = await fetchText(url, { accept: 'application/json', ...opts });
  if (!r) return null;
  try { return JSON.parse(r.text); } catch { return null; }
}

// ---------------------------------------------------------------------------
//  Tiny on-disk cache (per cache key). Best-effort — never throws.
// ---------------------------------------------------------------------------
function cacheFile(key) {
  return path.join(INGEST_CACHE_DIR, `${sha1(key)}.json`);
}

/** Write {ts, data} to disk for a key. Silent on failure. */
export async function cacheWrite(key, data) {
  try {
    await fs.mkdir(INGEST_CACHE_DIR, { recursive: true });
    await fs.writeFile(cacheFile(key), JSON.stringify({ ts: Date.now(), data }), 'utf8');
  } catch { /* best effort */ }
}

/** Read {ts, data} for a key if younger than ttlMs, else null. */
export async function cacheRead(key, ttlMs) {
  try {
    const raw = await fs.readFile(cacheFile(key), 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && Number.isFinite(parsed.ts) && Date.now() - parsed.ts < ttlMs) {
      return parsed.data;
    }
  } catch { /* no cache */ }
  return null;
}

/** Read the last cached value for a key regardless of age (stale fallback). */
export async function cacheReadStale(key) {
  try {
    const raw = await fs.readFile(cacheFile(key), 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && 'data' in parsed ? parsed.data : null;
  } catch { return null; }
}

// ---------------------------------------------------------------------------
//  Minimal RSS / Atom parser. Regex-based (no XML dependency) — good enough for
//  the simple press/release feeds we poll. Returns [] on anything unparseable.
//  Each item: { title, link, published (raw string|null), summary }
// ---------------------------------------------------------------------------
export function parseFeed(xml) {
  if (!xml || typeof xml !== 'string') return [];
  const out = [];
  // RSS uses <item>…</item>; Atom uses <entry>…</entry>. Handle both.
  const blocks = matchAll(xml, /<(item|entry)\b[\s\S]*?<\/\1>/gi);
  for (const block of blocks) {
    const title = clean(tag(block, 'title'));
    // RSS <link>url</link>; Atom <link href="url"/>.
    let link = clean(tag(block, 'link'));
    if (!link) {
      const m = block.match(/<link\b[^>]*href="([^"]+)"/i);
      if (m) link = m[1];
    }
    const published =
      clean(tag(block, 'pubDate')) ||
      clean(tag(block, 'published')) ||
      clean(tag(block, 'updated')) ||
      clean(tag(block, 'dc:date')) ||
      null;
    const summary = clean(tag(block, 'description') || tag(block, 'summary') || '');
    if (title || link) out.push({ title, link, published, summary });
  }
  return out;
}

// ---- tiny internal text helpers -------------------------------------------
function matchAll(str, re) {
  const res = [];
  let m;
  while ((m = re.exec(str)) !== null) res.push(m[0]);
  return res;
}
function tag(block, name) {
  const re = new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)<\\/${name}>`, 'i');
  const m = block.match(re);
  return m ? m[1] : '';
}
function clean(s) {
  if (!s) return '';
  return String(s)
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')   // unwrap CDATA
    .replace(/<[^>]+>/g, ' ')                         // strip nested tags
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Parse an arbitrary date-ish string to an ISO UTC string, or null. */
export function toUtcIso(raw) {
  if (!raw) return null;
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString();
}
