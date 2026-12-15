// =============================================================================
//  ingest/keylessAdapters.js — KEYLESS source adapters (Layer 1 / Phase A).
//
//  Each adapter is a small modular fetcher with the SAME contract:
//     async fetch({ force }) -> {
//        status: 'ok' | 'down',          // 'down' = unreachable/parse-failed
//        honestyLabel: 'REAL',           // keyless live sources are REAL
//        items: RawItem[],               // may be [] even when ok
//        error: string|null,
//     }
//  RawItem: { headline, summary, url, publishedAt(raw|null), sourceId,
//             eventType, rawText }
//
//  NO adapter throws — a failure returns {status:'down', items:[]} so one bad
//  host never breaks a cycle. Each has a per-request timeout + browser UA + disk
//  cache (TTL = the engine cadence, so a re-poll inside one interval is cheap).
//
//  Forex Factory is handled by REUSING services/forexFactoryCalendar.js (not
//  reimplemented here). Yahoo is an EXTRA input only, clearly secondary.
//  Not financial advice.
// =============================================================================
import { fetchText, fetchJson, parseFeed, cacheRead, cacheWrite, cacheReadStale } from './ingestHelpers.js';
import { INGESTION } from '../../config.js';
import { getHighImpactEvents } from '../forexFactoryCalendar.js';

const OK = (items) => ({ status: 'ok', honestyLabel: 'REAL', items, error: null });
const DOWN = (error) => ({ status: 'down', honestyLabel: 'REAL', items: [], error: String(error || 'unavailable') });

// Cache TTL = the configured cadence interval (fallback 30m) so an adapter polled
// twice within one cycle window serves disk instead of re-hitting the host.
function ttl() {
  return INGESTION.cadenceMs[INGESTION.cadence] || INGESTION.cadenceMs['30m'];
}

// ---------------------------------------------------------------------------
//  Generic RSS/Atom adapter factory (Fed, ECB, BoE, BoJ, BLS, BEA).
// ---------------------------------------------------------------------------
function rssAdapter({ sourceId, url, eventType }) {
  return async ({ force = false } = {}) => {
    try {
      if (!force) {
        const cached = await cacheRead(`rss:${sourceId}`, ttl());
        if (cached) return OK(cached);
      }
      const r = await fetchText(url, { accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml' });
      if (!r) {
        const stale = await cacheReadStale(`rss:${sourceId}`);
        return stale ? OK(stale) : DOWN('fetch failed');
      }
      const feed = parseFeed(r.text);
      const items = feed.slice(0, 40).map((e) => ({
        headline: e.title || '(untitled)',
        summary: e.summary || null,
        url: e.link || url,
        publishedAt: e.published || null,
        sourceId,
        eventType,
        rawText: `${e.title}\n${e.summary || ''}`.slice(0, 4000),
      }));
      await cacheWrite(`rss:${sourceId}`, items);
      return OK(items);
    } catch (err) {
      return DOWN(err && err.message);
    }
  };
}

// --- Central-bank RSS -------------------------------------------------------
export const fedRss = rssAdapter({ sourceId: 'fed_rss', url: 'https://www.federalreserve.gov/feeds/press_all.xml', eventType: 'central_bank' });
export const ecbRss = rssAdapter({ sourceId: 'ecb_rss', url: 'https://www.ecb.europa.eu/rss/press.html', eventType: 'central_bank' });
export const boeRss = rssAdapter({ sourceId: 'boe_rss', url: 'https://www.bankofengland.co.uk/rss/news', eventType: 'central_bank' });
export const bojRss = rssAdapter({ sourceId: 'boj_rss', url: 'https://www.boj.or.jp/en/rss/whatsnew.xml', eventType: 'central_bank' });

// --- Government statistics releases -----------------------------------------
export const blsReleases = rssAdapter({ sourceId: 'bls_releases', url: 'https://www.bls.gov/feed/bls_latest.rss', eventType: 'release' });
export const beaReleases = rssAdapter({ sourceId: 'bea_releases', url: 'https://apps.bea.gov/rss/rss.xml', eventType: 'release' });

// ---------------------------------------------------------------------------
//  GDELT DOC 2.0 — keyless global/market news (JSON ArtList).
// ---------------------------------------------------------------------------
const GDELT_QUERY =
  '(stock market OR Nasdaq OR "Federal Reserve" OR inflation OR tariffs OR '
  + 'semiconductor OR earnings) sourcelang:english';
export async function gdelt({ force = false } = {}) {
  const sourceId = 'gdelt_doc';
  try {
    if (!force) {
      const cached = await cacheRead(`gdelt:${sourceId}`, ttl());
      if (cached) return OK(cached);
    }
    const url = 'https://api.gdeltproject.org/api/v2/doc/doc?query='
      + encodeURIComponent(GDELT_QUERY)
      + '&mode=ArtList&maxrecords=60&timespan=1d&format=json&sort=datedesc';
    // GDELT's DOC API is frequently slow (10-15s) from shared IPs though it does
    // respond — give it a longer timeout so it isn't falsely marked down.
    const json = await fetchJson(url, { timeoutMs: 25_000 });
    if (!json || !Array.isArray(json.articles)) {
      const stale = await cacheReadStale(`gdelt:${sourceId}`);
      return stale ? OK(stale) : DOWN('fetch/parse failed');
    }
    const items = json.articles.slice(0, 60).map((a) => ({
      headline: (a.title || '(untitled)').trim(),
      summary: a.domain ? `via ${a.domain} (${a.sourcecountry || '??'})` : null,
      url: a.url || null,
      // GDELT seendate is like "20260214T153000Z" — normalize to ISO-ish.
      publishedAt: gdeltDate(a.seendate),
      sourceId,
      eventType: 'news',
      rawText: (a.title || '').slice(0, 2000),
    }));
    await cacheWrite(`gdelt:${sourceId}`, items);
    return OK(items);
  } catch (err) {
    return DOWN(err && err.message);
  }
}
function gdeltDate(s) {
  if (!s || typeof s !== 'string') return null;
  // 20260214T153000Z -> 2026-02-14T15:30:00Z
  const m = s.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z?$/);
  if (!m) return s;
  return `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z`;
}

// ---------------------------------------------------------------------------
//  SEC EDGAR — latest 8-K filings Atom feed. REQUIRES the contact-email UA.
// ---------------------------------------------------------------------------
export async function secEdgar({ force = false } = {}) {
  const sourceId = 'sec_edgar';
  try {
    if (!force) {
      const cached = await cacheRead(`sec:${sourceId}`, ttl());
      if (cached) return OK(cached);
    }
    const url = 'https://www.sec.gov/cgi-bin/browse-edgar?action=getcurrent&type=8-K&company=&dateb=&owner=include&count=40&output=atom';
    const r = await fetchText(url, { secUa: true, accept: 'application/atom+xml, application/xml, text/xml' });
    if (!r) {
      const stale = await cacheReadStale(`sec:${sourceId}`);
      return stale ? OK(stale) : DOWN('fetch failed (SEC may rate-limit / require UA)');
    }
    const feed = parseFeed(r.text);
    const items = feed.slice(0, 40).map((e) => ({
      headline: e.title || '(filing)',
      summary: e.summary || null,
      url: e.link || url,
      publishedAt: e.published || null,
      sourceId,
      eventType: 'filing',
      rawText: `${e.title}\n${e.summary || ''}`.slice(0, 3000),
    }));
    await cacheWrite(`sec:${sourceId}`, items);
    return OK(items);
  } catch (err) {
    return DOWN(err && err.message);
  }
}

// ---------------------------------------------------------------------------
//  Federal Register — JSON API (rules/notices; tariffs, regulatory actions).
// ---------------------------------------------------------------------------
export async function federalRegister({ force = false } = {}) {
  const sourceId = 'federal_register';
  try {
    if (!force) {
      const cached = await cacheRead(`fedreg:${sourceId}`, ttl());
      if (cached) return OK(cached);
    }
    const url = 'https://www.federalregister.gov/api/v1/documents.json'
      + '?per_page=25&order=newest&fields[]=title&fields[]=html_url&fields[]=publication_date&fields[]=type&fields[]=abstract';
    const json = await fetchJson(url);
    if (!json || !Array.isArray(json.results)) {
      const stale = await cacheReadStale(`fedreg:${sourceId}`);
      return stale ? OK(stale) : DOWN('fetch/parse failed');
    }
    const items = json.results.slice(0, 25).map((d) => ({
      headline: (d.title || '(notice)').trim(),
      summary: d.abstract || d.type || null,
      url: d.html_url || null,
      publishedAt: d.publication_date || null,
      sourceId,
      eventType: 'policy',
      rawText: `${d.title}\n${d.abstract || ''}`.slice(0, 3000),
    }));
    await cacheWrite(`fedreg:${sourceId}`, items);
    return OK(items);
  } catch (err) {
    return DOWN(err && err.message);
  }
}

// ---------------------------------------------------------------------------
//  OFAC (sanctions) + BIS (export controls) — via the Federal Register JSON API
//  agency filter.
//
//  WHY NOT THE AGENCIES' OWN FEEDS: OFAC's recent_actions.xml now 404s and
//  bis.doc.gov moved to a feed-less site (bis.gov, a JS app with no RSS). Rather
//  than scrape fragile HTML, we read the SAME official, VM-reachable source we
//  already trust for `federal_register`, filtered to each agency. Every OFAC
//  sanctions action and BIS rule is published there, so coverage is complete and
//  the honesty label stays REAL. Fails closed (marked down), never retry-loops.
// ---------------------------------------------------------------------------

/** Build a keyless adapter that pulls one agency's newest Federal Register docs. */
function federalRegisterAgency({ sourceId, agencySlug, eventType }) {
  return async function run({ force = false } = {}) {
    try {
      if (!force) {
        const cached = await cacheRead(`fedreg:${sourceId}`, ttl());
        if (cached) return OK(cached);
      }
      const url = 'https://www.federalregister.gov/api/v1/documents.json'
        + `?conditions[agencies][]=${encodeURIComponent(agencySlug)}`
        + '&per_page=20&order=newest'
        + '&fields[]=title&fields[]=html_url&fields[]=publication_date&fields[]=type&fields[]=abstract';
      const json = await fetchJson(url);
      if (!json || !Array.isArray(json.results)) {
        const stale = await cacheReadStale(`fedreg:${sourceId}`);
        return stale ? OK(stale) : DOWN('fetch/parse failed');
      }
      const items = json.results.slice(0, 20).map((d) => ({
        headline: (d.title || '(notice)').trim(),
        summary: d.abstract || d.type || null,
        url: d.html_url || null,
        publishedAt: d.publication_date || null,
        sourceId,
        eventType,
        rawText: `${d.title}\n${d.abstract || ''}`.slice(0, 3000),
      }));
      await cacheWrite(`fedreg:${sourceId}`, items);
      return OK(items);
    } catch (err) {
      return DOWN(err && err.message);
    }
  };
}

// OFAC sanctions actions (Office of Foreign Assets Control).
export const ofac = federalRegisterAgency({ sourceId: 'ofac_recent_actions', agencySlug: 'foreign-assets-control-office', eventType: 'geopolitics' });
// BIS export-control / entity-list actions (Bureau of Industry and Security).
export const bis = federalRegisterAgency({ sourceId: 'bis_commerce', agencySlug: 'industry-and-security-bureau', eventType: 'geopolitics' });

// ---------------------------------------------------------------------------
//  Forex Factory — REUSE the existing REAL adapter (do NOT reimplement).
//  Emits each High-impact event for the American currencies as a calendar item.
// ---------------------------------------------------------------------------
export async function forexFactory({ force = false } = {}) {
  const sourceId = 'forex_factory_calendar';
  try {
    const high = await getHighImpactEvents(['USD', 'CAD'], { force });
    if (high === null) return DOWN('calendar export unavailable');
    const items = high.map((e) => ({
      headline: `${e.currency} ${e.title}`,
      summary: `High-impact (${e.impact}) calendar event`,
      url: 'https://www.forexfactory.com/calendar',
      publishedAt: e.timeUtc,
      sourceId,
      eventType: 'calendar',
      rawText: `${e.currency} ${e.title}`,
    }));
    return OK(items);
  } catch (err) {
    return DOWN(err && err.message);
  }
}

// ---------------------------------------------------------------------------
//  Yahoo Finance — EXTRA input only (SKILL: not sole/primary). Keyless RSS of
//  headlines for the NASDAQ universe heavyweights. Clearly secondary.
// ---------------------------------------------------------------------------
export async function yahooExtra({ force = false } = {}) {
  const sourceId = 'yahoo_finance_news';
  try {
    if (!force) {
      const cached = await cacheRead(`yahoo:${sourceId}`, ttl());
      if (cached) return OK(cached);
    }
    const url = 'https://feeds.finance.yahoo.com/rss/2.0/headline?s=AAPL,MSFT,NVDA,AMZN,GOOGL,META,TSLA,AVGO,NFLX&region=US&lang=en-US';
    const r = await fetchText(url, { accept: 'application/rss+xml, application/xml, text/xml' });
    if (!r) {
      const stale = await cacheReadStale(`yahoo:${sourceId}`);
      return stale ? OK(stale) : DOWN('fetch failed');
    }
    const feed = parseFeed(r.text);
    const items = feed.slice(0, 40).map((e) => ({
      headline: e.title || '(untitled)',
      summary: e.summary || null,
      url: e.link || url,
      publishedAt: e.published || null,
      sourceId,
      eventType: 'news',
      rawText: `${e.title}\n${e.summary || ''}`.slice(0, 2000),
    }));
    await cacheWrite(`yahoo:${sourceId}`, items);
    return OK(items);
  } catch (err) {
    return DOWN(err && err.message);
  }
}

/** The ordered list of keyless adapters the engine runs each cycle. */
export const KEYLESS_ADAPTERS = [
  { id: 'gdelt_doc', run: gdelt },
  { id: 'fed_rss', run: fedRss },
  { id: 'ecb_rss', run: ecbRss },
  { id: 'boe_rss', run: boeRss },
  { id: 'boj_rss', run: bojRss },
  { id: 'bls_releases', run: blsReleases },
  { id: 'bea_releases', run: beaReleases },
  { id: 'sec_edgar', run: secEdgar },
  { id: 'federal_register', run: federalRegister },
  { id: 'ofac_recent_actions', run: ofac },
  { id: 'bis_commerce', run: bis },
  { id: 'forex_factory_calendar', run: forexFactory },
  { id: 'yahoo_finance_news', run: yahooExtra },
];
