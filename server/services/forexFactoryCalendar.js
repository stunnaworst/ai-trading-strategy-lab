// =============================================================================
//  forexFactoryCalendar.js — REAL economic calendar feed for the news guard.
//
//  Fetches Forex Factory's free, key-free weekly calendar JSON and normalizes it
//  into the shape the news guard needs. This is the REAL red-folder source: when
//  it is reachable, the news guard uses it (labelled REAL); when it is NOT, the
//  guard falls back to the ILLUSTRATIVE recurring windows in macro.js and keeps
//  failing CLOSED (see newsGuard.js).
//
//  Source feed (verified reachable, HTTP 200, no API key):
//    https://nfs.faireconomy.media/ff_calendar_thisweek.json
//  Each raw event looks like:
//    { title, country ("USD"|"JPY"|...; "All" = global), date (ISO8601 w/ offset),
//      impact ("High"|"Medium"|"Low"), forecast, previous }
//  Forex Factory "High" impact == the classic red folder.
//
//  HONESTY: this is a THIRD-PARTY aggregator, not an exchange feed — times and
//  classifications can occasionally differ from the official source. The guard
//  always surfaces which source produced its window (REAL vs ILLUSTRATIVE).
// =============================================================================
import fs from 'node:fs/promises';
import path from 'node:path';
import { CACHE_DIR } from '../config.js';

// Public weekly calendar feed (this calendar week, all currencies/impacts).
const FF_URL = 'https://nfs.faireconomy.media/ff_calendar_thisweek.json';
// Dedicated on-disk cache (separate from cache.js so it can keep its OWN TTL —
// cache.js is tied to the 30-min OHLCV TTL; the calendar changes less often).
const CACHE_FILE = path.join(CACHE_DIR, 'forex_factory_thisweek.json');
// Refresh at most this often. The weekly feed is stable intra-day, so ~45 min
// keeps us well-mannered toward the free source while staying fresh enough.
const TTL_MS = 1000 * 60 * 45;
// Abort the fetch if the source is slow/unreachable (fail fast → fall back).
const FETCH_TIMEOUT_MS = 8000;
// Forex Factory expects a normal browser User-Agent (a bare fetch UA is refused).
const USER_AGENT = 'Mozilla/5.0 (compatible; AITradingLab/1.0; +demo)';

// In-memory tier so repeated calls within one process don't re-read disk.
let mem = null; // { ts:number, events:object[] }

/** Normalize a raw impact string to the canonical set, or null if unknown. */
function normalizeImpact(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const s = raw.trim().toLowerCase();
  if (s === 'high') return 'High';
  if (s === 'medium') return 'Medium';
  if (s === 'low') return 'Low';
  return null; // "Holiday", "Non-Economic", blank, etc. → not a tradable-impact row
}

/**
 * Normalize the raw FF array into our event shape. Events without a usable date
 * or a recognised impact are skipped. Returns a (possibly empty) array.
 *   → { title, currency, timeUtc (ISO string), impact: 'High'|'Medium'|'Low' }
 */
function normalizeEvents(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const ev of raw) {
    if (!ev || typeof ev !== 'object') continue;
    const impact = normalizeImpact(ev.impact);
    if (!impact) continue; // keep only real High/Medium/Low rows
    const when = ev.date ? new Date(ev.date) : null;
    if (!when || Number.isNaN(when.getTime())) continue; // undated/all-day → skip
    const currency = String(ev.country || ev.currency || '').trim().toUpperCase();
    if (!currency) continue;
    out.push({
      title: String(ev.title || '').trim() || '(untitled event)',
      currency,
      timeUtc: when.toISOString(),
      impact,
    });
  }
  return out;
}

/** Read the on-disk cache; returns { ts, events } or null. */
async function readDiskCache() {
  try {
    const raw = await fs.readFile(CACHE_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && Array.isArray(parsed.events) && Number.isFinite(parsed.ts)) {
      return parsed;
    }
  } catch {
    // no cache yet / unreadable — fine
  }
  return null;
}

/** Best-effort write of the on-disk cache. Never throws. */
async function writeDiskCache(events) {
  try {
    await fs.mkdir(CACHE_DIR, { recursive: true });
    await fs.writeFile(CACHE_FILE, JSON.stringify({ ts: Date.now(), events }), 'utf8');
  } catch {
    // disk cache is best-effort; the in-memory tier still works
  }
}

/** Fetch + parse the live feed with a timeout + browser UA. Returns events or null. */
async function fetchLive() {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(FF_URL, {
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = await res.json();
    return normalizeEvents(json);
  } catch {
    return null; // network failure / timeout / bad JSON → caller falls back
  } finally {
    clearTimeout(t);
  }
}

/**
 * Return the normalized Forex Factory calendar for this week, or null if the
 * feed cannot be obtained (and no cache exists). Caching order:
 *   1. fresh in-memory  → return
 *   2. fresh on-disk    → return (and warm memory)
 *   3. fetch live       → cache (mem+disk) and return
 *   4. live failed      → serve STALE disk cache if any (clearly still usable)
 *   5. nothing anywhere → null  (caller fails closed via illustrative fallback)
 *
 * @param {{force?:boolean}} [opts] force=true bypasses the TTL (for tests).
 */
export async function getForexFactoryCalendar({ force = false } = {}) {
  const now = Date.now();

  // 1) fresh in-memory
  if (!force && mem && now - mem.ts < TTL_MS) return mem.events;

  // 2) fresh on-disk
  if (!force) {
    const disk = await readDiskCache();
    if (disk && now - disk.ts < TTL_MS) {
      mem = { ts: disk.ts, events: disk.events };
      return disk.events;
    }
  }

  // 3) fetch live
  const live = await fetchLive();
  if (live) {
    mem = { ts: Date.now(), events: live };
    await writeDiskCache(live);
    return live;
  }

  // 4) live failed → serve stale disk cache if we have one (better than nothing)
  const stale = mem || (await readDiskCache());
  if (stale && Array.isArray(stale.events)) {
    mem = stale;
    return stale.events;
  }

  // 5) nothing available
  return null;
}

/**
 * Convenience: High-impact (red-folder) events for the given currencies.
 * Returns an array (possibly empty) when the feed is available, or null when the
 * feed cannot be obtained at all (so the caller can distinguish "no red events"
 * from "no calendar" and fail closed appropriately).
 *
 * @param {string[]} currencies e.g. ['USD','CAD']
 * @param {{force?:boolean}} [opts]
 */
export async function getHighImpactEvents(currencies = ['USD'], opts = {}) {
  const all = await getForexFactoryCalendar(opts);
  if (all === null) return null; // feed unavailable → caller decides fallback
  const set = new Set(currencies.map((c) => String(c).toUpperCase()));
  return all.filter((e) => e.impact === 'High' && set.has(e.currency));
}
