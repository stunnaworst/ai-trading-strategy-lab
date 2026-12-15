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
//    GET /api/ingestion/items?channel=&limit=
//                                          — recent normalized items (labelled),
//                                            optionally filtered by NQ channel.
// =============================================================================
import { Router } from 'express';
import { getIngestionStatus } from '../services/ingestionEngine.js';
import { loadRecentNews } from '../store/db.js';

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
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 50, 1), 200);
    const channel = req.query.channel ? String(req.query.channel).trim().toLowerCase() : null;
    // Over-fetch when filtering so we can still return up to `limit` matches.
    let items = loadRecentNews(channel ? Math.min(limit * 4, 400) : limit);
    if (channel) {
      items = items.filter((it) => Array.isArray(it.nqChannels) &&
        it.nqChannels.map((c) => String(c).toLowerCase()).includes(channel));
      items = items.slice(0, limit);
    }
    res.json({
      ok: true, kind: 'ingestion-items', disclaimer: DISCLAIMER,
      channel: channel || 'all',
      count: items.length,
      honestyLabels: ['REAL', 'ADAPTER_PENDING', 'ILLUSTRATIVE'],
      items,
    });
  } catch (err) {
    res.json({ ok: false, kind: 'ingestion-items', disclaimer: DISCLAIMER, items: [], error: String(err && err.message || err) });
  }
});
