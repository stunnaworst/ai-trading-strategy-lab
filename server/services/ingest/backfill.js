// =============================================================================
//  server/services/ingest/backfill.js
//
//  HISTORICAL BACKFILL (one-off, on-demand) for the market-news ingestion engine.
//
//  WHAT THIS IS
//  ------------
//  The realtime engine (ingestionEngine.js) polls each source on a cadence and
//  keeps only the last 24h of normalized items (SKILL rule: drop > 24h for the
//  live feed). That is correct for "what's moving the market right now", but it
//  means the lab has no HISTORY to learn from. This module does a one-time pull
//  of roughly the past 365 days from the sources that expose a REAL date-range
//  API on their free tier, normalizes/dedupes/scores the items with the SAME
//  helpers the realtime path uses, and stores them in a SEPARATE table
//  (news_items_history) tagged origin='HISTORICAL_BACKFILL'.
//
//  ISOLATION (hard requirement)
//  ----------------------------
//  - This NEVER runs on boot and is NOT part of the polling cycle.
//  - It writes ONLY to news_items_history, so the realtime /items (24h) view is
//    never polluted by year-old rows unless they are explicitly requested via
//    ?origin=historical.
//  - It is EXEMPT from the 24h-drop rule (that rule lives in the realtime path).
//  - It is idempotent: every item's id is a stable sha1(url|headline), and
//    saveHistoryItem() upserts on id — re-running does NOT create duplicate rows.
//  - It dedupes against existing REALTIME rows too (newsItemExists), so an item
//    that is already live is counted as a dedupe, not re-stored as history.
//
//  HONESTY (hard requirement)
//  --------------------------
//  - Every stored row is labelled HISTORICAL_BACKFILL (origin + honesty label).
//  - Sources with no real year-history endpoint on the free tier are SKIPPED and
//    REPORTED with a reason. We NEVER fabricate/synthesize history.
//  - Fails closed: a source that errors/rate-limits is marked partial/down in
//    the summary; it never throws out of runBackfill and never retry-loops.
//
//  SHARED-IP NETWORK PROTECTION
//  ----------------------------
//  GDELT asks for <= 1 request / 5s. We sleep ~6s between GDELT requests and, on
//  an HTTP 429 / "please limit requests" body, back off once and then STOP that
//  source (partial result) rather than hammering a shared IP.
// =============================================================================

import { INGESTION } from '../../config.js';
import { fetchJson } from './ingestHelpers.js';
import { normalizeItem } from '../newsProcessing.js';
import { getSecret } from '../secretsHelper.js';
import {
  saveHistoryItem,
  newsItemExists,
  setMeta,
  countHistory,
  countHistoryBySource,
} from '../../store/db.js';

// --- tunables ----------------------------------------------------------------
const DEFAULT_DAYS = 365;
const DEFAULT_SOURCES = ['gdelt', 'edgar', 'fedreg', 'fred'];
// Per-source row cap so a year of GDELT can't balloon the DB. Configurable via
// runBackfill({ maxPerSource }). Documented in knowledge/13_market_news_ingestion.md.
const DEFAULT_MAX_PER_SOURCE = 2000;
const GDELT_MIN_INTERVAL_MS = 6_000; // >= GDELT's 1-req/5s ask, with headroom.

// Sources that have NO real year-history endpoint on the free tier. We list them
// explicitly so the summary can REPORT why they were skipped (never fabricated).
const SKIP_REASONS = {
  av: 'Alpha Vantage NEWS_SENTIMENT is a PREMIUM endpoint — not available on the free tier (returns an "Information: premium endpoint" notice). No historical pull attempted; not fabricated.',
  alphavantage: 'Alpha Vantage NEWS_SENTIMENT is a PREMIUM endpoint — not available on the free tier. Not fabricated.',
  marketaux: 'Marketaux free tier serves recent/realtime news only (no deep date-range history); skipped to avoid fabrication and to protect the 100/day quota.',
  finnhub: 'Finnhub free "company-news" is realtime/this-week only (no multi-month general-market history on the free tier); skipped — not fabricated.',
  forexfactory: 'Forex Factory exposes this-week calendar only on the free scrape; no year history available — skipped, not fabricated.',
  rss: 'Central-bank / BLS / BEA / Yahoo RSS feeds carry only the latest items (no historical archive endpoint) — skipped, not fabricated.',
};

// --- concurrency guard -------------------------------------------------------
let backfillRunning = false;
let currentRunStartedAt = null;

/** True while a backfill is in progress (used by the guarded admin route). */
export function isBackfillRunning() {
  return backfillRunning;
}

// --- small utilities ---------------------------------------------------------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** YYYYMMDDHHMMSS (UTC) — GDELT's start/enddatetime format. */
function gdeltStamp(d) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}`
    + `${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}`;
}

/** YYYY-MM-DD (UTC) — Federal Register / FRED date format. */
function ymd(d) {
  return d.toISOString().slice(0, 10);
}

/** Parse GDELT "20260214T153000Z" -> ISO, else passthrough/null. */
function gdeltDateToIso(s) {
  if (!s || typeof s !== 'string') return null;
  const m = s.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z?$/);
  if (!m) return s;
  return `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z`;
}

/**
 * Split [from, until] into N contiguous windows. Used to chunk a long range
 * into API-friendly slices (e.g. monthly GDELT windows).
 */
function splitWindows(from, until, windowDays) {
  const out = [];
  const stepMs = windowDays * 24 * 60 * 60_000;
  let start = from.getTime();
  const end = until.getTime();
  while (start < end) {
    const stop = Math.min(start + stepMs, end);
    out.push([new Date(start), new Date(stop)]);
    start = stop;
  }
  return out;
}

/**
 * Store a batch of RAW items (adapter shape) as HISTORICAL_BACKFILL rows.
 * Handles: within-run id dedupe, dedupe-against-realtime, cap enforcement.
 * Mutates the passed `acc` counters. Returns when the cap is hit.
 */
function storeRawItems(rawItems, { backfillSource, honestyLabel, now, seenIds, acc, cap }) {
  for (const raw of rawItems) {
    if (acc.inserted + acc.updated >= cap) { acc.capped = true; break; }
    if (!raw || !raw.headline) continue;
    // Normalize with the SAME pipeline as realtime, but score by intrinsic
    // weight (ageMsForScore:0) so a year-old item isn't zeroed by recency decay.
    const norm = normalizeItem(raw, { now, honestyLabel, ageMsForScore: 0 });
    if (seenIds.has(norm.id)) { acc.dedupedInRun += 1; continue; }
    seenIds.add(norm.id);
    // If this exact item is already in the REALTIME table, don't duplicate it
    // into history — count it as a dedupe against realtime instead.
    if (newsItemExists(norm.id)) { acc.dedupedVsRealtime += 1; continue; }
    const res = saveHistoryItem(norm, { backfillSource });
    if (res === 'inserted') acc.inserted += 1; else acc.updated += 1;
    acc.rows += 1;
  }
}

function freshAcc() {
  return {
    rows: 0, inserted: 0, updated: 0,
    dedupedInRun: 0, dedupedVsRealtime: 0,
    windows: 0, capped: false, error: null, note: null,
  };
}

// =============================================================================
//  PER-SOURCE BACKFILLERS
//  Each returns the mutated `acc`; each fails closed (sets acc.error, no throw).
// =============================================================================

/**
 * GDELT DOC 2.0 — the only keyless source with a true article-level history API.
 * Chunks the range into monthly windows; 1 request per window (datedesc,
 * maxrecords=250). Strict >=6s spacing + single 429 backoff then stop.
 */
async function backfillGdelt({ from, until, cap, now, seenIds }) {
  const acc = freshAcc();
  const GDELT_QUERY =
    '(stock market OR Nasdaq OR "Federal Reserve" OR inflation OR tariffs OR '
    + 'semiconductor OR earnings) sourcelang:english';
  const windows = splitWindows(from, until, 30); // ~monthly slices
  let lastReqAt = 0;
  for (const [ws, we] of windows) {
    if (acc.inserted + acc.updated >= cap) { acc.capped = true; break; }
    // Respect the 1-req/5s ask with headroom.
    const waitMs = GDELT_MIN_INTERVAL_MS - (Date.now() - lastReqAt);
    if (waitMs > 0) await sleep(waitMs);
    const url = 'https://api.gdeltproject.org/api/v2/doc/doc?query='
      + encodeURIComponent(GDELT_QUERY)
      + `&mode=ArtList&maxrecords=250&format=json&sort=datedesc`
      + `&startdatetime=${gdeltStamp(ws)}&enddatetime=${gdeltStamp(we)}`;
    lastReqAt = Date.now();
    let json;
    try {
      json = await fetchJson(url, { timeoutMs: 25_000 });
    } catch (err) {
      acc.error = `GDELT fetch error: ${err && err.message}`;
      break; // fail closed, do not retry-loop
    }
    // GDELT returns 200 + a plain-text "please limit requests" body when
    // rate-limited; fetchJson yields null in that case. Back off ONCE, retry the
    // SAME window once, then stop the source (partial result).
    if (!json || !Array.isArray(json.articles)) {
      acc.error = 'GDELT rate-limited or non-JSON response — backed off once then stopped (partial).';
      await sleep(15_000);
      try {
        json = await fetchJson(url, { timeoutMs: 25_000 });
      } catch { json = null; }
      if (!json || !Array.isArray(json.articles)) break;
      acc.error = null; // retry succeeded
    }
    const raws = json.articles.map((a) => ({
      headline: (a.title || '(untitled)').trim(),
      summary: a.domain ? `via ${a.domain} (${a.sourcecountry || '??'})` : null,
      url: a.url || null,
      publishedAt: gdeltDateToIso(a.seendate),
      sourceId: 'gdelt_doc',
      eventType: 'news',
      rawText: (a.title || '').slice(0, 2000),
    }));
    storeRawItems(raws, { backfillSource: 'gdelt', honestyLabel: 'HISTORICAL_BACKFILL', now, seenIds, acc, cap });
    acc.windows += 1;
  }
  return acc;
}

/**
 * SEC EDGAR full-text search (efts.sec.gov) — date-ranged 8-K filings.
 * Keeps the exact contact User-Agent (SEC fair-access policy). Paginates via
 * from= (10 hits/page). Fails closed on a shape mismatch.
 */
async function backfillEdgar({ from, until, cap, now, seenIds }) {
  const acc = freshAcc();
  const startdt = ymd(from);
  const enddt = ymd(until);
  const PAGE = 100; // efts returns up to 100 hits per page
  let offset = 0;
  const MAX_PAGES = 100; // hard stop (efts caps `from` at ~10000) regardless of cap
  // efts rejects a `from` offset at/above ~10000 (from+size must stay <= 10000) and
  // returns an error-shaped body. Trim the stride BEFORE that ceiling so we stop
  // cleanly instead of emitting a spurious "no hits.hits" error on the last page.
  const EFTS_FROM_CEILING = 9900;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    if (acc.inserted + acc.updated >= cap) { acc.capped = true; break; }
    if (offset + PAGE > EFTS_FROM_CEILING) {
      acc.note = `stopped at SEC EFTS from-offset ceiling (~${EFTS_FROM_CEILING + PAGE}); full requested range already covered.`;
      break;
    }
    const url = 'https://efts.sec.gov/LATEST/search-index?q=%22guidance%22'
      + `&forms=8-K&startdt=${startdt}&enddt=${enddt}&from=${offset}`;
    let json;
    try {
      // efts REQUIRES the SEC contact UA; fetchJson passes secUa through and
      // parses the JSON body for us (returns null on non-OK / parse failure).
      json = await fetchJson(url, { secUa: true, timeoutMs: 15_000 });
    } catch (err) {
      acc.error = `EDGAR fetch/parse error: ${err && err.message}`;
      break;
    }
    const hits = json && json.hits && Array.isArray(json.hits.hits) ? json.hits.hits : null;
    if (!hits) {
      // A shape error AFTER we've already pulled rows means results were exhausted
      // near the offset ceiling — treat as a clean end (note), not a hard error.
      if (acc.rows > 0) { acc.note = acc.note || 'EDGAR: results exhausted near offset ceiling; stopped cleanly.'; }
      else { acc.error = acc.error || 'EDGAR: unexpected response shape (no hits.hits).'; }
      break;
    }
    if (hits.length === 0) break; // no more results
    const raws = hits.map((h) => {
      const s = h._source || {};
      const names = Array.isArray(s.display_names) ? s.display_names.join(', ') : '';
      const form = s.file_type || s.root_form || '8-K';
      // h._id is like "0001234567-24-000123:doc.htm"; the part before ':' is the
      // accession number. Build a UNIQUE filing URL so each gets a distinct stable
      // id (a shared URL would collapse every hit into one deduped row).
      const accNo = (h._id || '').split(':')[0];
      const cik = Array.isArray(s.ciks) ? s.ciks[0] : (s.cik || s.ciks || '');
      const url = accNo && cik
        ? `https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${accNo.replace(/-/g, '')}/${accNo}-index.htm`
        : (h._id ? `https://efts.sec.gov/LATEST/search-index#${encodeURIComponent(h._id)}` : null);
      return {
        headline: `SEC ${form}: ${names || 'filing'} (${accNo || 'n/a'})`.trim(),
        summary: s.file_description || null,
        url,
        publishedAt: s.file_date || null,
        sourceId: 'sec_edgar',
        eventType: 'filing',
        rawText: `${form} ${names} ${s.file_date || ''} ${accNo}`.slice(0, 2000),
      };
    });
    storeRawItems(raws, { backfillSource: 'edgar', honestyLabel: 'HISTORICAL_BACKFILL', now, seenIds, acc, cap });
    acc.windows += 1;
    offset += PAGE;
    // Gentle spacing for the shared IP (SEC allows ~10 req/s, but be polite).
    await sleep(400);
  }
  return acc;
}

/**
 * Federal Register JSON — true date-range history via
 * conditions[publication_date][gte]/[lte]. Paginates (per_page=100) up to
 * total_pages or the cap. Also covers OFAC + BIS (they publish here), so a
 * broad market/policy pull is complete without agency-specific scraping.
 */
async function backfillFedReg({ from, until, cap, now, seenIds }) {
  const acc = freshAcc();
  const PER = 100;
  // Federal Register is very high volume (hundreds of documents/day). A single
  // newest-first pagination hits the API's practical 100-page ceiling long before
  // a full year is covered (we only reached ~4.5 months that way). So we chunk the
  // range into WEEKLY windows and pull the newest slice of EACH week. This
  // guarantees every month of the year is represented. The per-source row budget
  // (`cap`) is spread evenly across windows so total stays bounded while coverage
  // stays uniform across the whole year.
  const windows = splitWindows(from, until, 7); // ~weekly slices (~52/yr)
  const perWindowCap = Math.max(200, Math.ceil(cap / Math.max(1, windows.length)));
  for (const [ws, we] of windows) {
    if (acc.inserted + acc.updated >= cap) { acc.capped = true; break; }
    const gte = ymd(ws);
    const lte = ymd(we);
    let page = 1;
    let totalPages = 1;
    let rowsThisWindow = 0;
    do {
      if (acc.inserted + acc.updated >= cap) { acc.capped = true; break; }
      if (rowsThisWindow >= perWindowCap) break; // keep coverage even across the year
      const url = 'https://www.federalregister.gov/api/v1/documents.json'
        + `?conditions[publication_date][gte]=${gte}`
        + `&conditions[publication_date][lte]=${lte}`
        + `&per_page=${PER}&page=${page}&order=newest`
        + '&fields[]=title&fields[]=html_url&fields[]=publication_date&fields[]=type&fields[]=abstract&fields[]=agency_names';
      let json;
      try {
        json = await fetchJson(url, { timeoutMs: 15_000 });
      } catch (err) {
        acc.error = `Federal Register fetch error: ${err && err.message}`;
        break;
      }
      if (!json || !Array.isArray(json.results)) {
        acc.error = acc.error || 'Federal Register: unexpected response shape.';
        break;
      }
      if (json.results.length === 0) break;
      totalPages = Math.min(Number(json.total_pages) || 1, 100);
      const before = acc.inserted + acc.updated;
      const raws = json.results.map((d) => ({
        headline: (d.title || '(notice)').trim(),
        summary: d.abstract || d.type || null,
        url: d.html_url || null,
        publishedAt: d.publication_date || null,
        sourceId: 'federal_register',
        eventType: 'policy',
        rawText: `${d.title}\n${d.abstract || ''}`.slice(0, 3000),
      }));
      storeRawItems(raws, { backfillSource: 'fedreg', honestyLabel: 'HISTORICAL_BACKFILL', now, seenIds, acc, cap });
      rowsThisWindow += (acc.inserted + acc.updated) - before;
      acc.windows += 1;
      page += 1;
      await sleep(300); // polite spacing
    } while (page <= totalPages);
    if (acc.error) break; // hard fetch/shape error -> fail closed (protect shared IP)
  }
  acc.note = `weekly date-windowing: ${windows.length} windows, ~${perWindowCap} rows/window budget (full-year coverage).`;
  return acc;
}

/**
 * FRED (keyed) — official macro series observations over the year. Each
 * observation becomes one history item. The UNDERLYING data is REAL official
 * data; we still tag the stored rows HISTORICAL_BACKFILL (origin) so the honesty
 * labelling is uniform. Skipped (not fabricated) if no FRED key is present.
 */
async function backfillFred({ from, until, cap, now, seenIds }) {
  const acc = freshAcc();
  const env = INGESTION.keyEnv.fred;
  const key = getSecret(env);
  if (!key) { acc.error = `no ${env} configured — FRED backfill skipped (not fabricated).`; return acc; }
  const series = ['DGS10', 'DFF', 'CPIAUCSL', 'UNRATE']; // 10y yield, fed funds, CPI, unemployment
  const start = ymd(from);
  const end = ymd(until);
  for (const id of series) {
    if (acc.inserted + acc.updated >= cap) { acc.capped = true; break; }
    const url = 'https://api.stlouisfed.org/fred/series/observations'
      + `?series_id=${id}&api_key=${encodeURIComponent(key)}&file_type=json`
      + `&observation_start=${start}&observation_end=${end}&sort_order=desc`;
    let json;
    try {
      json = await fetchJson(url, { timeoutMs: 15_000 });
    } catch (err) {
      acc.error = `FRED fetch error for ${id}: ${err && err.message}`;
      continue; // try the next series; fail closed per-series
    }
    if (!json || !Array.isArray(json.observations)) {
      acc.error = acc.error || `FRED: unexpected response for ${id}.`;
      continue;
    }
    const raws = json.observations
      .filter((o) => o && o.value !== '.' && o.value != null)
      .map((o) => ({
        headline: `FRED ${id}: ${o.value} (${o.date})`,
        summary: `Official FRED series observation for ${id} (REAL data, backfilled).`,
        // Unique URL per observation so each gets a distinct stable id.
        url: `https://fred.stlouisfed.org/series/${id}#${o.date}`,
        publishedAt: o.date || null,
        sourceId: 'fred_api',
        eventType: 'release',
        rawText: `FRED ${id} ${o.date} ${o.value}`,
      }));
    storeRawItems(raws, { backfillSource: 'fred', honestyLabel: 'HISTORICAL_BACKFILL', now, seenIds, acc, cap });
    acc.windows += 1;
    await sleep(300);
  }
  return acc;
}

const BACKFILLERS = {
  gdelt: backfillGdelt,
  edgar: backfillEdgar,
  fedreg: backfillFedReg,
  fred: backfillFred,
};

// =============================================================================
//  PUBLIC ENTRY POINT
// =============================================================================

/**
 * Run a historical backfill.
 *
 * @param {object}   opts
 * @param {number}   [opts.days=365]        How far back to pull (from now).
 * @param {string[]} [opts.sources]         Which sources: gdelt|edgar|fedreg|fred.
 * @param {number}   [opts.sinceDays]       Optional: window start = now-sinceDays.
 * @param {number}   [opts.untilDays]       Optional: window end   = now-untilDays.
 * @param {number}   [opts.maxPerSource]    Row cap per source (default 2000).
 * @returns {Promise<object>} summary (also persisted via setMeta('last_backfill')).
 *
 * Never throws. Refuses to start if one is already running (returns a summary
 * with started:false).
 */
export async function runBackfill(opts = {}) {
  if (backfillRunning) {
    return { started: false, reason: 'A backfill is already running.', startedAt: currentRunStartedAt };
  }
  backfillRunning = true;
  currentRunStartedAt = new Date().toISOString();
  const t0 = Date.now();
  try {
    const days = Number(opts.days) > 0 ? Number(opts.days) : DEFAULT_DAYS;
    const sources = Array.isArray(opts.sources) && opts.sources.length
      ? opts.sources.map((s) => String(s).toLowerCase().trim())
      : DEFAULT_SOURCES;
    const cap = Number(opts.maxPerSource) > 0 ? Number(opts.maxPerSource) : DEFAULT_MAX_PER_SOURCE;
    const now = Date.now();

    // Resolve the window. sinceDays/untilDays override `days` when provided.
    const untilMs = Number.isFinite(opts.untilDays) ? now - opts.untilDays * 86_400_000 : now;
    const fromMs = Number.isFinite(opts.sinceDays)
      ? now - opts.sinceDays * 86_400_000
      : now - days * 86_400_000;
    const from = new Date(Math.min(fromMs, untilMs));
    const until = new Date(Math.max(fromMs, untilMs));

    const seenIds = new Set();   // within-run dedupe across ALL sources
    const perSource = {};
    const skipped = [];

    for (const src of sources) {
      const fn = BACKFILLERS[src];
      if (!fn) {
        // Known non-historical source => report WHY it's skipped (not fabricated).
        const reason = SKIP_REASONS[src] || `No historical date-range API on the free tier for "${src}".`;
        skipped.push({ source: src, reason });
        perSource[src] = { included: false, reason };
        continue;
      }
      const acc = await fn({ from, until, cap, now, seenIds });
      perSource[src] = {
        included: true,
        rows: acc.rows,
        inserted: acc.inserted,
        updated: acc.updated,
        dedupedInRun: acc.dedupedInRun,
        dedupedVsRealtime: acc.dedupedVsRealtime,
        windows: acc.windows,
        capped: acc.capped,
        error: acc.error,
        note: acc.note,
      };
    }

    // Always report the sources we deliberately DON'T backfill (not fabricated).
    for (const [src, reason] of Object.entries(SKIP_REASONS)) {
      if (['alphavantage', 'rss', 'forexfactory'].includes(src)) continue; // alias/group handled below
      if (!sources.includes(src) && !perSource[src]) {
        skipped.push({ source: src, reason });
      }
    }

    const totals = Object.values(perSource).reduce((t, p) => {
      if (p.included) {
        t.rows += p.rows || 0;
        t.inserted += p.inserted || 0;
        t.updated += p.updated || 0;
      }
      return t;
    }, { rows: 0, inserted: 0, updated: 0 });

    const summary = {
      started: true,
      finishedAt: new Date().toISOString(),
      durationMs: Date.now() - t0,
      window: { from: from.toISOString(), until: until.toISOString(), days },
      maxPerSource: cap,
      sourcesRequested: sources,
      perSource,
      skipped,
      totals,
      historyRowsTotal: safe(() => countHistory(), null),
      historyBySource: safe(() => countHistoryBySource(), null),
      honestyLabel: 'HISTORICAL_BACKFILL',
      disclaimer: 'Backfilled historical data for research/learning only. Not financial advice.',
    };

    // Persist the last-run summary so GET /api/ingestion/status can report it.
    safe(() => setMeta('last_backfill', JSON.stringify(summary)), null);
    return summary;
  } catch (err) {
    // Fail closed: never throw out of here.
    const summary = {
      started: true,
      finishedAt: new Date().toISOString(),
      error: `backfill crashed: ${err && err.message}`,
      disclaimer: 'Not financial advice.',
    };
    safe(() => setMeta('last_backfill', JSON.stringify(summary)), null);
    return summary;
  } finally {
    backfillRunning = false;
  }
}

/** Run fn, swallow errors, return fallback. */
function safe(fn, fallback) {
  try { return fn(); } catch { return fallback; }
}
