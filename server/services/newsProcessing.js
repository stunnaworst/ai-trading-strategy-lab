// =============================================================================
//  newsProcessing.js — the PROCESSING PIPELINE for the ingestion engine
//  (Layer 1 / Phase A). Pure + synchronous + dependency-free and heavily unit
//  tested: given RAW items from the adapters, it produces clean, deduped, scored
//  NEWS ITEMS ready for persistence.
//
//  Steps (per the market-news-ingestion SKILL):
//    1. Normalize every timestamp to UTC ISO 8601 (keep received_at = now).
//    2. Drop items older than 24h on first sight (still counted/logged).
//    3. Deduplicate: group near-identical headlines (same URL, OR headline
//       similarity > 0.85 within a 2-hour window). Keep ONE record with
//       duplicate_count + the union of sources.
//    4. Tag credibility tier from the source registry (official/wire/…/company).
//    5. Tag NQ relevance (high/medium/low/none) + channel tags.
//    6. Rule-based impact score = credibility × relevance × recency × eventType,
//       each 0..1 → product clamped 0..1.
//
//  Honesty: provider sentiment is passed through verbatim with its provider name;
//  nothing is invented. Not financial advice.
// =============================================================================
import { INGESTION } from '../config.js';
import { getSource } from './sourceRegistry.js';
import { sha1 } from './ingest/ingestHelpers.js';

// Credibility tier → numeric weight (0..1).
const CREDIBILITY_WEIGHT = Object.freeze({
  official: 1.0, wire: 0.85, established: 0.7, company: 0.6, low: 0.3,
});
// Event type → weight (0..1): official releases/policy move markets more than generic news.
const EVENT_TYPE_WEIGHT = Object.freeze({
  release: 1.0, central_bank: 1.0, policy: 0.9, filing: 0.8,
  calendar: 0.85, geopolitics: 0.8, news: 0.6,
});

// NQ relevance keyword maps → channel tags (SKILL channels).
const TICKERS = ['AAPL', 'MSFT', 'NVDA', 'AMZN', 'GOOGL', 'GOOG', 'META', 'TSLA', 'AVGO', 'COST', 'NFLX', 'AMD', 'PEP', 'ADBE', 'QCOM', 'INTC'];
const CHANNEL_KEYWORDS = {
  rates: ['fed', 'fomc', 'interest rate', 'rate cut', 'rate hike', 'yield', 'treasury', 'powell', 'ecb', 'boe', 'boj', 'central bank', 'monetary'],
  heavyweight: ['apple', 'microsoft', 'nvidia', 'amazon', 'alphabet', 'google', 'meta', 'tesla', 'broadcom', 'netflix', 'earnings'],
  chips: ['semiconductor', 'chip', 'nvidia', 'amd', 'tsmc', 'foundry', 'export control', 'entity list', 'wafer'],
  broad_risk: ['nasdaq', 's&p', 'stock market', 'equities', 'selloff', 'rally', 'recession', 'gdp', 'cpi', 'inflation', 'jobs', 'payroll', 'unemployment'],
  dollar: ['dollar', 'dxy', 'usd', 'currency', 'forex'],
  energy: ['oil', 'crude', 'opec', 'wti', 'brent', 'natural gas', 'energy'],
  geopolitics: ['sanction', 'tariff', 'war', 'conflict', 'ukraine', 'china', 'taiwan', 'election', 'geopolit'],
  regulation: ['sec ', 'regulation', 'antitrust', 'ftc', 'doj', 'federal register', 'rule', 'ofac', 'bis'],
};

/** Credibility tier for a sourceId, from the registry (fallback 'established'). */
export function credibilityFor(sourceId) {
  const s = getSource(sourceId);
  return (s && s.credibilityTier) || 'established';
}

/** Normalize a raw item: UTC timestamps, stable id, credibility, relevance, score. */
export function normalizeItem(raw, { now = Date.now(), honestyLabel = 'REAL', ageMsForScore } = {}) {
  const publishedAt = toUtc(raw.publishedAt) || new Date(now).toISOString();
  const receivedAt = new Date(now).toISOString();
  const credibility = credibilityFor(raw.sourceId);
  const { relevance, channels, tickers } = classifyNq(`${raw.headline || ''} ${raw.summary || ''}`);
  const ageMs = now - Date.parse(publishedAt);
  // For HISTORICAL backfill, scoring by "age relative to now" would zero out every
  // year-old item (recency decays to 0 past 24h). Callers can pass ageMsForScore=0
  // so the impact reflects the item's INTRINSIC weight (credibility × relevance ×
  // eventType) at its own publish time, not how stale it is today.
  const scoreAge = Number.isFinite(ageMsForScore) ? ageMsForScore : ageMs;
  const impact = impactScore({ credibility, relevance, ageMs: scoreAge, eventType: raw.eventType });
  const id = sha1(raw.url || `${raw.headline}|${raw.sourceId}`);
  return {
    id,
    headline: String(raw.headline || '(untitled)').trim(),
    summary: raw.summary ? String(raw.summary).trim() : null,
    url: raw.url || null,
    sources: [raw.sourceId],
    duplicateCount: 1,
    credibility,
    publishedAt,
    receivedAt,
    tickers,
    nqChannels: channels,
    nqRelevance: relevance,
    providerSentiment: raw.providerSentiment || null,
    eventType: raw.eventType || 'news',
    impactScore: impact,
    honestyLabel, // REAL / ADAPTER_PENDING / ILLUSTRATIVE
    rawText: raw.rawText || null,
  };
}

/** Convert any date-ish value to a UTC ISO string, or null. */
export function toUtc(raw) {
  if (!raw) return null;
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/** NQ relevance classification → {relevance, channels[], tickers[]}. */
export function classifyNq(text) {
  const lower = String(text || '').toLowerCase();
  const channels = [];
  for (const [ch, kws] of Object.entries(CHANNEL_KEYWORDS)) {
    if (kws.some((k) => lower.includes(k))) channels.push(ch);
  }
  const tickers = TICKERS.filter((t) => new RegExp(`\\b${t}\\b`).test(lower.toUpperCase()));
  let relevance = 'none';
  if (channels.includes('heavyweight') || channels.includes('chips') || tickers.length) relevance = 'high';
  else if (channels.includes('rates') || channels.includes('broad_risk')) relevance = 'medium';
  else if (channels.length) relevance = 'low';
  return { relevance, channels, tickers };
}

/** Recency weight 1..0 over the 24h window (linear decay; 0 past 24h). */
export function recencyWeight(ageMs) {
  if (!Number.isFinite(ageMs)) return 0.5;
  if (ageMs <= 0) return 1;
  const max = INGESTION.itemMaxAgeMs;
  if (ageMs >= max) return 0;
  return 1 - ageMs / max;
}

/** Relevance label → weight (0..1). */
function relevanceWeight(rel) {
  return { high: 1.0, medium: 0.66, low: 0.33, none: 0.1 }[rel] ?? 0.1;
}

/** Rule-based impact score (0..1) = credibility × relevance × recency × eventType. */
export function impactScore({ credibility, relevance, ageMs, eventType }) {
  const c = CREDIBILITY_WEIGHT[credibility] ?? 0.5;
  const r = relevanceWeight(relevance);
  const rec = recencyWeight(ageMs);
  const et = EVENT_TYPE_WEIGHT[eventType] ?? 0.6;
  return round2(Math.max(0, Math.min(1, c * r * rec * et)));
}

// ---------------------------------------------------------------------------
//  Near-duplicate detection: character-trigram Dice coefficient (0..1).
// ---------------------------------------------------------------------------
export function similarity(a, b) {
  const s1 = normStr(a); const s2 = normStr(b);
  if (!s1 || !s2) return 0;
  if (s1 === s2) return 1;
  const t1 = trigrams(s1); const t2 = trigrams(s2);
  if (!t1.size || !t2.size) return 0;
  let inter = 0;
  for (const g of t1) if (t2.has(g)) inter++;
  return (2 * inter) / (t1.size + t2.size);
}
function normStr(s) { return String(s || '').toLowerCase().replace(/[^a-z0-9 ]/g, '').replace(/\s+/g, ' ').trim(); }
function trigrams(s) {
  const padded = `  ${s} `;
  const set = new Set();
  for (let i = 0; i < padded.length - 2; i++) set.add(padded.slice(i, i + 3));
  return set;
}

/**
 * The full pipeline: raw items (with per-source honesty labels) → clean, deduped,
 * scored, in-24h news items. Items already in `existing` (recent DB rows) are used
 * to merge duplicates across cycles.
 *
 * @param {Array} rawWithLabels  [{raw, honestyLabel}]
 * @param {Object} [opts]
 * @param {number} [opts.now]        current time ms (for tests)
 * @param {Array}  [opts.existing]   recent already-stored items (for cross-cycle dedupe)
 * @returns {{items:Array, stats:{fetched:number, dropped24h:number, deduped:number, kept:number}}}
 */
export function processCycle(rawWithLabels = [], { now = Date.now(), existing = [] } = {}) {
  const stats = { fetched: rawWithLabels.length, dropped24h: 0, deduped: 0, kept: 0 };

  // 1+2) normalize + drop >24h
  const normalized = [];
  for (const { raw, honestyLabel } of rawWithLabels) {
    const item = normalizeItem(raw, { now, honestyLabel });
    const ageMs = now - Date.parse(item.publishedAt);
    if (ageMs > INGESTION.itemMaxAgeMs) { stats.dropped24h++; continue; }
    normalized.push(item);
  }

  // Seed the dedupe pool with recent existing items so cross-cycle copies merge.
  const pool = existing.map((e) => ({ ...e }));

  // 3) dedupe (same URL, or similarity>threshold within the 2h window)
  for (const item of normalized) {
    const match = findDuplicate(pool, item, now);
    if (match) {
      stats.deduped++;
      match.duplicateCount = (match.duplicateCount || 1) + 1;
      match.sources = Array.from(new Set([...(match.sources || []), ...item.sources]));
      // Keep the higher-credibility / higher-impact record's headline.
      if ((item.impactScore || 0) > (match.impactScore || 0)) {
        match.headline = item.headline;
        match.impactScore = item.impactScore;
      }
    } else {
      pool.push(item);
    }
  }

  // Only return items that were NOT pre-seeded from `existing` OR that gained a
  // duplicate this cycle — but for persistence we upsert all pool items freshly
  // seen/updated. Simplicity: return pool entries that are new OR touched.
  const existingIds = new Set(existing.map((e) => e.id));
  const items = pool.filter((p) => !existingIds.has(p.id) || p.duplicateCount > 1);
  stats.kept = pool.filter((p) => !existingIds.has(p.id)).length;
  return { items: pool.filter((p) => !existingIds.has(p.id)), allTouched: items, stats };
}

/** Find an existing near-duplicate of `item` in `pool` within the 2h window. */
function findDuplicate(pool, item, now) {
  const win = INGESTION.dedupeWindowMs;
  const thr = INGESTION.dedupeSimilarity;
  for (const p of pool) {
    if (item.url && p.url && item.url === p.url) return p;
    const dt = Math.abs(Date.parse(item.publishedAt) - Date.parse(p.publishedAt));
    if (Number.isFinite(dt) && dt <= win && similarity(item.headline, p.headline) > thr) return p;
  }
  return null;
}

function round2(n) { return Math.round((Number(n) || 0) * 100) / 100; }
