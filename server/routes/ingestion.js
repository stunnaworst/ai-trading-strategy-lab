// =============================================================================
//  routes/ingestion.js — READ-ONLY views over the Layer 1 ingestion engine.
//
//  These routes expose the market-news-ingestion engine's health and recent
//  normalized items. They DO NOT touch trading/gate behavior — ingestion is a
//  one-way upstream stage (ingest -> clean data -> learning). Full honesty labels
//  are included everywhere (REAL / ADAPTER_PENDING / ILLUSTRATIVE). Not financial
//  advice.
//
//    GET /api/ingestion/status             — heartbeat, feed_ok, per-source
//                                            status, cadence, last cycle, counts.
//    GET /api/ingestion/items?channel=&limit=&origin=historical&from=&to=
//                                          — recent normalized items (labelled),
//                                            optionally filtered by NQ channel;
//                                            ?origin=historical (or ?history=1)
//                                            serves the HISTORICAL_BACKFILL table
//                                            with an optional publishedAt range.
//    POST /api/ingestion/backfill          — guarded trigger for a one-off
//                                            historical backfill (refuses if one
//                                            is already running). Runs in the
//                                            background and returns a job summary.
// =============================================================================
import { Router } from 'express';
import { getIngestionStatus } from '../services/ingestionEngine.js';
import { loadRecentNews, loadHistory } from '../store/db.js';
import { runBackfill, isBackfillRunning } from '../services/ingest/backfill.js';

export const ingestionRouter = Router();

const DISCLAIMER = 'Data-ingestion stage only (Layer 1). Not financial advice.';

/** GET /api/ingestion/status — health snapshot + fail-closed heartbeat check. */
ingestionRouter.get('/status', (_req, res) => {
  try {
    const status = getIngestionStatus();
    res.json({ ok: true, kind: 'ingestion-status', disclaimer: DISCLAIMER, ...status });
  } catch (err) {
    // Fail closed — report feed down rather than 500-ing.
    res.json({
      ok: false, kind: 'ingestion-status', disclaimer: DISCLAIMER,
      feedOk: false, error: String(err && err.message || err),
    });
  }
});

/**
 * GET /api/ingestion/items?channel=<tag>&limit=<n>
 * Returns recent normalized/deduped/scored items, newest first. Each item keeps
 * its honesty label. Optional NQ-channel filter (e.g. rates, usd, risk, tech).
 */
ingestionRouter.get('/items', (req, res) => {
  try {
    const channel = req.query.channel ? String(req.query.channel).trim().toLowerCase() : null;
    // HISTORICAL view: ?origin=historical or ?history=1 serves the backfill table
    // (NOT the realtime 24h feed). Optional publishedAt range via ?from=&?to=
    // (ISO dates) and ?source= (gdelt|edgar|fedreg|fred).
    const wantHistory = String(req.query.origin || '').toLowerCase() === 'historical'
      || req.query.history === '1' || req.query.history === 'true';
    if (wantHistory) {
      const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 100, 1), 1000);
      const items = loadHistory({
        fromIso: req.query.from ? String(req.query.from) : undefined,
        untilIso: req.query.to ? String(req.query.to) : undefined,
        source: req.query.source ? String(req.query.source).toLowerCase() : undefined,
        channel: channel || undefined,
        limit,
      });
      return res.json({
        ok: true, kind: 'ingestion-items', origin: 'historical', disclaimer: DISCLAIMER,
        channel: channel || 'all',
        range: { from: req.query.from || null, to: req.query.to || null },
        source: req.query.source || 'all',
        count: items.length,
        honestyLabels: ['HISTORICAL_BACKFILL'],
        items,
      });
    }

    // REALTIME view (default) — last 24h normalized items.
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 50, 1), 200);
    // Over-fetch when filtering so we can still return up to `limit` matches.
    let items = loadRecentNews(channel ? Math.min(limit * 4, 400) : limit);
    if (channel) {
      items = items.filter((it) => Array.isArray(it.nqChannels) &&
        it.nqChannels.map((c) => String(c).toLowerCase()).includes(channel));
      items = items.slice(0, limit);
    }
    return res.json({
      ok: true, kind: 'ingestion-items', origin: 'realtime', disclaimer: DISCLAIMER,
      channel: channel || 'all',
      count: items.length,
      honestyLabels: ['REAL', 'ADAPTER_PENDING', 'ILLUSTRATIVE'],
      items,
    });
  } catch (err) {
    res.json({ ok: false, kind: 'ingestion-items', disclaimer: DISCLAIMER, items: [], error: String(err && err.message || err) });
  }
});

/**
 * POST /api/ingestion/backfill — guarded one-off historical backfill trigger.
 *
 * Body (JSON, all optional): { days, sources:[...], sinceDays, untilDays, maxPerSource }
 *
 * Guard: refuses (HTTP 409) if a backfill is already running, so it can't be
 * spammed. Otherwise it starts the run in the BACKGROUND (a year-long pull takes
 * minutes) and returns an accepted-job summary immediately. Poll
 * GET /api/ingestion/status (lastBackfill) for the result. Idempotent — re-runs
 * never duplicate rows. Backfill is upstream-only (never affects gate/trading).
 */
ingestionRouter.post('/backfill', (req, res) => {
  try {
    if (isBackfillRunning()) {
      return res.status(409).json({
        ok: false, kind: 'ingestion-backfill', disclaimer: DISCLAIMER,
        started: false, reason: 'A backfill is already running.',
      });
    }
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const opts = {
      days: body.days,
      sources: Array.isArray(body.sources) ? body.sources : undefined,
      sinceDays: body.sinceDays,
      untilDays: body.untilDays,
      maxPerSource: body.maxPerSource,
    };
    // Fire-and-forget: run in the background; errors are captured in the summary
    // (runBackfill never throws) and persisted to meta for /status to report.
    runBackfill(opts).catch(() => {});
    return res.status(202).json({
      ok: true, kind: 'ingestion-backfill', disclaimer: DISCLAIMER,
      started: true,
      accepted: {
        days: opts.days ?? 365,
        sources: opts.sources ?? ['gdelt', 'edgar', 'fedreg', 'fred'],
        sinceDays: opts.sinceDays ?? null,
        untilDays: opts.untilDays ?? null,
        maxPerSource: opts.maxPerSource ?? 2000,
      },
      note: 'Backfill started in the background. Poll GET /api/ingestion/status (lastBackfill) for the result.',
      honestyLabel: 'HISTORICAL_BACKFILL',
    });
  } catch (err) {
    res.json({ ok: false, kind: 'ingestion-backfill', disclaimer: DISCLAIMER, started: false, error: String(err && err.message || err) });
  }
});
