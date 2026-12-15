// =============================================================================
//  ingestionEngine.js — Layer 1 "market-news-ingestion" engine (Phase A).
//
//  An ALWAYS-ON, in-process polling loop that runs ALONGSIDE watchLoop.js. It is
//  NOT a platform scheduled task (those are hourly-minimum); the sub-minute /
//  "always-on" cadence the SKILL targets is only possible with an in-process
//  timer. Cadence is SELECTABLE in server/config.js (INGESTION.cadence):
//  'always-on' (~60s) | 15m | 30m | 45m | 60m | 120m. Default 30m (conservative,
//  to respect free-tier limits and shared-IP network protections).
//
//  Each cycle:
//    1. Run every keyless adapter (REAL live data) + every keyed adapter
//       (currently ADAPTER_PENDING — inert, no network call, no key).
//    2. Persist the raw payload per source (30-day retention for provenance).
//    3. Feed the raw items through the processing pipeline (newsProcessing.js):
//       UTC-normalize, drop >24h, dedupe (>0.85 similarity within 2h), score.
//    4. Persist normalized/deduped/scored items.
//    5. Compute per-source status + feed_ok and write a heartbeat health row.
//    6. Prune (24h items / 30-day raw) and schedule the next cycle.
//
//  FAIL CLOSED: no adapter throws; one bad host only marks itself down. The
//  engine never throws out of a cycle. Honesty labels are carried end-to-end
//  (REAL for live keyless, ADAPTER_PENDING for keyed-without-key). Not financial
//  advice — this is a data-ingestion stage, not a trading signal.
// =============================================================================
import { INGESTION } from '../config.js';
import { KEYLESS_ADAPTERS } from './ingest/keylessAdapters.js';
import { KEYED_ADAPTERS, quotaUsage } from './ingest/keyedAdapters.js';
import { sha1 } from './ingest/ingestHelpers.js';
import { processCycle } from './newsProcessing.js';
import {
  saveRawPayload, saveNewsItem, loadNewsSince, saveIngestionHealth,
  loadLatestHealth, pruneIngestion, countNewsItems, countRawPayloads,
  getMeta, countHistory, countHistoryBySource, saveHistoryItem,
} from '../store/db.js';

// --- Module-level singleton state (guards against double-start) --------------
let running = false;        // engine started?
let timer = null;           // setTimeout handle for the next cycle
let cycleInProgress = false; // overlap guard (a slow cycle must not re-enter)
let lastCycle = null;       // in-memory snapshot of the most recent cycle result
let cycleCount = 0;

// Per-source consecutive-failure counter. A source is reported "down" only after
// INGESTION.downAfterFailures consecutive failed cycles (transient blips don't
// flip it). ADAPTER_PENDING / degraded reset the streak (they're not failures).
const failStreak = new Map(); // sourceId -> number

/** True on Sat/Sun UTC — weekend data is still collected, just labelled. */
function isWeekend(d = new Date()) {
  const wd = d.getUTCDay();
  return wd === 0 || wd === 6;
}

/** Resolve one adapter safely — it must never throw, but double-guard anyway. */
async function runAdapter(entry, force) {
  try {
    const res = await entry.run({ force });
    return { id: entry.id, res: res || { status: 'down', items: [], error: 'empty result', honestyLabel: 'REAL' } };
  } catch (err) {
    // Adapters are contractually non-throwing; this is a last-resort safety net.
    return { id: entry.id, res: { status: 'down', items: [], error: String(err && err.message || err), honestyLabel: 'REAL' } };
  }
}

/**
 * Derive the reported status for a source from this cycle's raw status plus the
 * consecutive-failure streak. 'down' is only surfaced after N consecutive fails.
 */
function reportedStatus(sourceId, rawStatus) {
  if (rawStatus === 'ADAPTER_PENDING') { failStreak.set(sourceId, 0); return 'adapter_pending'; }
  if (rawStatus === 'degraded') { failStreak.set(sourceId, 0); return 'degraded'; }
  if (rawStatus === 'ok') { failStreak.set(sourceId, 0); return 'ok'; }
  // Anything else is a failure this cycle.
  const n = (failStreak.get(sourceId) || 0) + 1;
  failStreak.set(sourceId, n);
  return n >= INGESTION.downAfterFailures ? 'down' : 'degraded';
}

/** One full ingestion cycle. Never throws. */
async function runCycle({ force = false } = {}) {
  if (cycleInProgress) {
    // SKILL: log overlap and skip — never run two cycles at once.
    console.warn('[ingestion] overlap_skipped — previous cycle still running');
    return { overlapSkipped: true };
  }
  cycleInProgress = true;
  const startedAt = Date.now();
  const now = startedAt;
  const weekend = isWeekend(new Date(now));
  const sources = {};           // sourceId -> { status, count, label, error, note }
  const rawWithLabels = [];     // [{ raw, honestyLabel }] feeding the pipeline

  try {
    // 1) Run ALL adapters concurrently (each is independent + non-throwing).
    const all = [...KEYLESS_ADAPTERS, ...KEYED_ADAPTERS];
    const settled = await Promise.all(all.map((e) => runAdapter(e, force)));

    // 2) Persist raw payloads + collect items for the pipeline.
    for (const { id, res } of settled) {
      const status = reportedStatus(id, res.status);
      const items = Array.isArray(res.items) ? res.items : [];
      sources[id] = {
        status,
        count: items.length,
        label: res.honestyLabel || (status === 'adapter_pending' ? 'ADAPTER_PENDING' : 'REAL'),
        error: res.error || null,
        note: res.note || res.pendingReason || null,
      };

      // Raw payload retention (30d) — one row per source per cycle, even when
      // empty/down, so health history is auditable.
      try {
        saveRawPayload({
          id: sha1(`${id}|${startedAt}`),
          sourceId: id,
          fetchedAt: new Date(startedAt).toISOString(),
          status,
          payload: { status: res.status, count: items.length, error: res.error || null, items },
        });
      } catch (e) {
        console.warn(`[ingestion] saveRawPayload failed for ${id}:`, e && e.message);
      }

      // Items carry their adapter's honesty label (REAL / ADAPTER_PENDING).
      // ADAPTER_PENDING adapters return [] so nothing enters the live pipeline.
      const label = res.honestyLabel || 'REAL';
      for (const raw of items) rawWithLabels.push({ raw, honestyLabel: label });
    }

    // 3) Processing pipeline. Seed cross-cycle dedupe with items from the last
    //    2h so near-duplicates arriving in separate cycles still merge.
    const since = new Date(now - INGESTION.dedupeWindowMs).toISOString();
    const existing = loadNewsSince(since);
    const { items: freshItems, allTouched, stats } = processCycle(rawWithLabels, { now, existing });

    // 4) Persist normalized items (upsert — dedupe-merge handled by the pipeline
    //    + the DB upsert on id). Tag the weekend flag for honest labelling.
    const toPersist = allTouched && allTouched.length ? allTouched : freshItems;
    let persisted = 0;
    for (const it of toPersist) {
      try { saveNewsItem({ ...it, weekend }); persisted++; }
      catch (e) { console.warn('[ingestion] saveNewsItem failed:', e && e.message); }
    }

    // 4b) FORWARD-FILL SAFETY NET. Archive each newly-seen REAL item into the
    //     permanent corpus (news_items_history, origin REALTIME_ARCHIVE, keeping
    //     its REAL label). The learning corpus then grows forward every cycle, so
    //     a failed one-off historical pull (e.g. GDELT rate-limited) is NOT fatal:
    //     we still capture that source going forward with zero extra network use.
    //     Upsert-on-id => no duplicates; writes ONLY to history (24h feed untouched).
    let archived = 0;
    for (const it of freshItems) {
      if ((it.honestyLabel || 'REAL') !== 'REAL') continue; // skip non-REAL (e.g. ADAPTER_PENDING)
      try {
        saveHistoryItem({ ...it, weekend }, { backfillSource: 'realtime', origin: 'REALTIME_ARCHIVE' });
        archived++;
      } catch (e) { console.warn('[ingestion] archive-to-history failed:', e && e.message); }
    }

    // 5) feed_ok (SKILL): false if (Finnhub AND GDELT both down) OR calendar
    //    export failed. Finnhub is ADAPTER_PENDING without a key, which we treat
    //    as "not healthy" here (fail-closed): with no Finnhub key the feed leans
    //    on GDELT + the calendar export, so if either of THOSE fails, fail closed.
    const gdeltOk = sources['gdelt_doc'] && sources['gdelt_doc'].status === 'ok';
    const finnhubOk = sources['finnhub_news'] && sources['finnhub_news'].status === 'ok';
    const calendarOk = sources['forex_factory_calendar'] && sources['forex_factory_calendar'].status === 'ok';
    const feedOk = !((!finnhubOk && !gdeltOk) || !calendarOk);

    // 6) Heartbeat health row.
    const cycleMs = Date.now() - startedAt;
    const health = {
      heartbeatAt: new Date().toISOString(),
      cycleMs,
      cadence: INGESTION.cadence,
      feedOk,
      weekend,
      sources,
      stats: { ...stats, persisted, rawFetched: rawWithLabels.length },
      notes: feedOk ? null : 'feed_ok=false (fail-closed): core keyless source or calendar export unavailable',
    };
    try { saveIngestionHealth(health); } catch (e) { console.warn('[ingestion] saveIngestionHealth failed:', e && e.message); }

    // 7) Prune retention windows.
    try {
      pruneIngestion({ itemMaxAgeMs: INGESTION.itemMaxAgeMs, rawRetentionMs: INGESTION.rawRetentionMs, now });
    } catch (e) { console.warn('[ingestion] pruneIngestion failed:', e && e.message); }

    cycleCount++;
    lastCycle = {
      at: health.heartbeatAt, cycleMs, feedOk, weekend, cadence: INGESTION.cadence,
      stats: health.stats, sources,
    };
    const okCount = Object.values(sources).filter((s) => s.status === 'ok').length;
    console.log(`[ingestion] cycle #${cycleCount} done in ${cycleMs}ms — ${okCount}/${all.length} sources ok, kept=${stats.kept}, deduped=${stats.deduped}, dropped24h=${stats.dropped24h}, feed_ok=${feedOk}`);
    return lastCycle;
  } catch (err) {
    // Whole-cycle safety net — still record a down heartbeat (fail closed).
    console.error('[ingestion] cycle error (fail-closed):', err && err.message);
    try {
      saveIngestionHealth({
        heartbeatAt: new Date().toISOString(),
        cycleMs: Date.now() - startedAt,
        cadence: INGESTION.cadence,
        feedOk: false,
        weekend,
        sources,
        stats: {},
        notes: `cycle error: ${String(err && err.message || err)}`,
      });
    } catch { /* ignore */ }
    return { error: String(err && err.message || err) };
  } finally {
    cycleInProgress = false;
  }
}

/** Schedule the next cycle at the configured cadence interval. */
function scheduleNext() {
  if (!running) return;
  const interval = INGESTION.cadenceMs[INGESTION.cadence] || INGESTION.cadenceMs['30m'];
  timer = setTimeout(async () => {
    await runCycle();
    scheduleNext();
  }, interval);
  if (timer && typeof timer.unref === 'function') timer.unref(); // don't hold the event loop open
}

/**
 * Start the in-process ingestion engine. Idempotent — a second call is a no-op
 * (guards against double-start if both watchLoop wiring and index.js call it).
 */
export function startIngestionEngine() {
  if (running) { console.warn('[ingestion] already running — start ignored'); return; }
  if (!INGESTION.enabled) { console.log('[ingestion] disabled via INGESTION_ENABLED=0 — not starting'); return; }
  running = true;
  const interval = INGESTION.cadenceMs[INGESTION.cadence] || INGESTION.cadenceMs['30m'];
  console.log(`[ingestion] starting — cadence=${INGESTION.cadence} (${Math.round(interval / 1000)}s), keyless=${KEYLESS_ADAPTERS.length}, keyed=${KEYED_ADAPTERS.length} (pending until keys)`);
  // Kick off an immediate first cycle (non-blocking), then schedule on cadence.
  runCycle().then(scheduleNext).catch(() => scheduleNext());
}

/** Stop the engine (used by tests). */
export function stopIngestionEngine() {
  running = false;
  if (timer) { clearTimeout(timer); timer = null; }
}

/** Manually trigger one cycle (used by tests / diagnostics). */
export async function runOneCycle(opts) { return runCycle(opts); }

/**
 * Status snapshot for the read-only route. Combines the persisted latest health
 * row with in-memory liveness + a fail-closed staleness check: a heartbeat older
 * than INGESTION.heartbeatStaleMs (5 min) => feed considered DOWN regardless of
 * the stored feed_ok flag.
 */
export function getIngestionStatus() {
  const latest = loadLatestHealth();
  const now = Date.now();
  let stale = true;
  let ageMs = null;
  if (latest && latest.heartbeatAt) {
    ageMs = now - Date.parse(latest.heartbeatAt);
    stale = !(Number.isFinite(ageMs) && ageMs <= INGESTION.heartbeatStaleMs);
  }
  // Fail closed: stale heartbeat overrides any stored feed_ok=true.
  const feedOk = !!(latest && latest.feedOk) && !stale;
  return {
    running,
    enabled: INGESTION.enabled,
    cadence: INGESTION.cadence,
    cadenceMs: INGESTION.cadenceMs[INGESTION.cadence] || null,
    cycleCount,
    heartbeatAt: latest ? latest.heartbeatAt : null,
    heartbeatAgeMs: ageMs,
    heartbeatStale: stale,
    heartbeatStaleThresholdMs: INGESTION.heartbeatStaleMs,
    feedOk,
    storedFeedOk: latest ? latest.feedOk : null,
    weekend: latest ? latest.weekend : isWeekend(),
    lastCycleMs: latest ? latest.cycleMs : null,
    sources: latest ? latest.sources : {},
    stats: latest ? latest.stats : {},
    notes: latest ? latest.notes : null,
    counts: {
      newsItems: safeCount(countNewsItems),
      rawPayloads: safeCount(countRawPayloads),
      historyItems: safeCount(countHistory),
    },
    historyBySource: safeCount(countHistoryBySource) || {},
    quotas: {
      marketaux: { used: quotaUsage('marketaux'), limit: INGESTION.quotas.marketaux },
      alphavantage: { used: quotaUsage('alphavantage'), limit: INGESTION.quotas.alphavantage },
    },
    // Last HISTORICAL_BACKFILL run summary (counts per source, window, skipped
    // sources + reasons). Null until a backfill has been run. See
    // services/ingest/backfill.js and POST /api/ingestion/backfill.
    lastBackfill: safeParseMeta('last_backfill'),
    honestyLabels: ['REAL', 'ADAPTER_PENDING', 'ILLUSTRATIVE', 'HISTORICAL_BACKFILL'],
    disclaimer: 'Data-ingestion stage only. Not financial advice.',
  };
}

/** Read a JSON meta value, returning null on absence/parse error. */
function safeParseMeta(key) {
  try {
    const v = getMeta(key);
    return v ? JSON.parse(v) : null;
  } catch { return null; }
}

function safeCount(fn) { try { return fn(); } catch { return null; } }
