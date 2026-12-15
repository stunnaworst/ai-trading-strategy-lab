// =============================================================================
//  ingest/keyedAdapters.js — KEYED source adapters (Layer 1 / Phase A).
//
//  These are written NOW but stay INERT until an API key is present. With NO key
//  configured (the current state — no keys are set for any of these), each
//  adapter returns:
//     { status: 'ADAPTER_PENDING', honestyLabel: 'ADAPTER_PENDING', items: [] }
//  It NEVER errors and NEVER makes a network call. When a key is added to the
//  environment later, the same adapter goes live automatically.
//
//  Free-tier daily quotas (Marketaux 100/day, Alpha Vantage 25/day) are enforced
//  by a simple in-process per-day counter so the adapters cannot blow the quota
//  the moment a key arrives. Finnhub is per-minute (handled by cadence); FRED is
//  generous. Not financial advice.
// =============================================================================
import { fetchJson } from './ingestHelpers.js';
import { INGESTION } from '../../config.js';
import { getSecret } from '../secretsHelper.js';

// --- Simple per-UTC-day request counter (resets at UTC midnight) ------------
const counters = new Map(); // key -> { day:'YYYY-MM-DD', used:number }
function utcDay() { return new Date().toISOString().slice(0, 10); }
/** Returns true if a request is allowed under `limit`; increments on allow. */
function allow(key, limit) {
  if (!limit) return true; // no daily cap
  const day = utcDay();
  const c = counters.get(key);
  if (!c || c.day !== day) { counters.set(key, { day, used: 0 }); }
  const cur = counters.get(key);
  if (cur.used >= limit) return false;
  cur.used += 1;
  return true;
}
/** Current usage for status display. */
export function quotaUsage(key) {
  const c = counters.get(key);
  return c && c.day === utcDay() ? c.used : 0;
}

const PENDING = (reason) => ({
  status: 'ADAPTER_PENDING',
  honestyLabel: 'ADAPTER_PENDING',
  items: [],
  error: null,
  pendingReason: reason || 'API key not configured',
});
const OK = (items) => ({ status: 'ok', honestyLabel: 'REAL', items, error: null });
const DOWN = (error) => ({ status: 'down', honestyLabel: 'REAL', items: [], error: String(error || 'unavailable') });
const QUOTA = (key, limit) => ({
  status: 'degraded', honestyLabel: 'REAL', items: [], error: null,
  note: `daily quota reached (${quotaUsage(key)}/${limit}) — paused until UTC midnight`,
});

/** True when a key env var holds a non-empty value. */
function hasKey(name) {
  const v = getSecret(name);
  return typeof v === 'string' && v.trim().length > 0;
}

// ---------------------------------------------------------------------------
//  Finnhub — /news (general). 60 calls/min free (per-minute, not per-day).
// ---------------------------------------------------------------------------
export async function finnhub({ force = false } = {}) {
  const env = INGESTION.keyEnv.finnhub;
  if (!hasKey(env)) return PENDING(`set ${env} to enable Finnhub`);
  try {
    const key = getSecret(env);
    const json = await fetchJson(`https://finnhub.io/api/v1/news?category=general&token=${encodeURIComponent(key)}`);
    if (!Array.isArray(json)) return DOWN('fetch/parse failed');
    const items = json.slice(0, 50).map((a) => ({
      headline: a.headline || '(untitled)',
      summary: a.summary || null,
      url: a.url || null,
      publishedAt: a.datetime ? new Date(a.datetime * 1000).toISOString() : null,
      sourceId: 'finnhub_news',
      eventType: 'news',
      rawText: `${a.headline}\n${a.summary || ''}`.slice(0, 2000),
      providerSentiment: null, // Finnhub /news has no sentiment on the free tier
    }));
    return OK(items);
  } catch (err) { return DOWN(err && err.message); }
}

// ---------------------------------------------------------------------------
//  Marketaux — /v1/news/all. 100 req/day, 3 articles/req (free). Sentiment -1..1.
// ---------------------------------------------------------------------------
export async function marketaux({ force = false } = {}) {
  const env = INGESTION.keyEnv.marketaux;
  if (!hasKey(env)) return PENDING(`set ${env} to enable Marketaux`);
  const limit = INGESTION.quotas.marketaux;
  if (!allow('marketaux', limit)) return QUOTA('marketaux', limit);
  try {
    const key = getSecret(env);
    const url = `https://api.marketaux.com/v1/news/all?language=en&filter_entities=true&api_token=${encodeURIComponent(key)}`;
    const json = await fetchJson(url);
    if (!json || !Array.isArray(json.data)) return DOWN('fetch/parse failed');
    const items = json.data.slice(0, 3).map((a) => ({
      headline: a.title || '(untitled)',
      summary: a.description || null,
      url: a.url || null,
      publishedAt: a.published_at || null,
      sourceId: 'marketaux_news',
      eventType: 'news',
      rawText: `${a.title}\n${a.description || ''}`.slice(0, 2000),
      providerSentiment: pickMarketauxSentiment(a),
    }));
    return OK(items);
  } catch (err) { return DOWN(err && err.message); }
}
function pickMarketauxSentiment(a) {
  const ents = Array.isArray(a.entities) ? a.entities : [];
  const scores = ents.map((e) => Number(e.sentiment_score)).filter((n) => Number.isFinite(n));
  if (!scores.length) return null;
  const avg = scores.reduce((s, n) => s + n, 0) / scores.length;
  return [{ provider: 'marketaux', score: Math.round(avg * 100) / 100 }];
}

// ---------------------------------------------------------------------------
//  Alpha Vantage — NEWS_SENTIMENT. 25 req/day (free).
// ---------------------------------------------------------------------------
export async function alphaVantage({ force = false } = {}) {
  const env = INGESTION.keyEnv.alphavantage;
  if (!hasKey(env)) return PENDING(`set ${env} to enable Alpha Vantage NEWS_SENTIMENT`);
  const limit = INGESTION.quotas.alphavantage;
  if (!allow('alphavantage', limit)) return QUOTA('alphavantage', limit);
  try {
    const key = getSecret(env);
    const url = `https://www.alphavantage.co/query?function=NEWS_SENTIMENT&topics=technology,economy_macro&apikey=${encodeURIComponent(key)}`;
    const json = await fetchJson(url);
    // Alpha Vantage returns HTTP 200 with an explanatory field instead of `feed`
    // when the endpoint is premium-gated, rate-limited, or the key is bad. Surface
    // that verbatim so the status is self-explanatory (NEWS_SENTIMENT became a
    // PREMIUM endpoint — it is NOT available on the free tier).
    if (json && (json.Information || json.Note || json['Error Message'])) {
      const msg = json.Information || json.Note || json['Error Message'];
      const premium = /premium/i.test(String(msg));
      return {
        status: 'degraded', honestyLabel: 'REAL', items: [], error: null,
        note: premium
          ? 'Alpha Vantage NEWS_SENTIMENT is a PREMIUM endpoint — not available on the free tier.'
          : String(msg).slice(0, 200),
      };
    }
    if (!json || !Array.isArray(json.feed)) return DOWN('fetch/parse failed');
    const items = json.feed.slice(0, 20).map((a) => ({
      headline: a.title || '(untitled)',
      summary: a.summary || null,
      url: a.url || null,
      publishedAt: avDate(a.time_published) || null,
      sourceId: 'alpha_vantage_news_sentiment',
      eventType: 'news',
      rawText: `${a.title}\n${a.summary || ''}`.slice(0, 2000),
      providerSentiment: Number.isFinite(Number(a.overall_sentiment_score))
        ? [{ provider: 'alphavantage', score: Math.round(Number(a.overall_sentiment_score) * 100) / 100 }]
        : null,
    }));
    return OK(items);
  } catch (err) { return DOWN(err && err.message); }
}
function avDate(s) {
  // Alpha Vantage: 20260214T153000 -> ISO
  if (!s || typeof s !== 'string') return null;
  const m = s.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})$/);
  return m ? `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z` : s;
}

// ---------------------------------------------------------------------------
//  FRED — official economic series. Generous limits. We pull the latest
//  observation of a couple of headline series as "release confirmation" items.
// ---------------------------------------------------------------------------
export async function fred({ force = false } = {}) {
  const env = INGESTION.keyEnv.fred;
  if (!hasKey(env)) return PENDING(`set ${env} to enable FRED`);
  try {
    const key = getSecret(env);
    const series = ['DGS10', 'DTWEXBGS']; // 10-yr yield, broad USD index
    const items = [];
    for (const id of series) {
      const url = `https://api.stlouisfed.org/fred/series/observations?series_id=${id}`
        + `&api_key=${encodeURIComponent(key)}&file_type=json&sort_order=desc&limit=1`;
      const json = await fetchJson(url);
      const obs = json && Array.isArray(json.observations) ? json.observations[0] : null;
      if (obs) {
        items.push({
          headline: `FRED ${id} latest: ${obs.value} (${obs.date})`,
          summary: `Official series observation for ${id}`,
          url: `https://fred.stlouisfed.org/series/${id}`,
          publishedAt: obs.date || null,
          sourceId: 'fred_api',
          eventType: 'release',
          rawText: `FRED ${id} ${obs.date} ${obs.value}`,
        });
      }
    }
    return OK(items);
  } catch (err) { return DOWN(err && err.message); }
}

/** The ordered list of keyed adapters the engine runs each cycle. */
export const KEYED_ADAPTERS = [
  { id: 'finnhub_news', run: finnhub },
  { id: 'marketaux_news', run: marketaux },
  { id: 'alpha_vantage_news_sentiment', run: alphaVantage },
  { id: 'fred_api', run: fred },
];
