// =============================================================================
//  routes/market.js — Market context endpoints (clock, breadth, macro, KB).
//
//  These power the header session clock, the Live Watch panel, and the KB
//  citations shown in the UI. All are READ-ONLY and safe to poll.
//
//    GET /api/market/clock        → ET session + sub-phase + flatten countdown
//    GET /api/market/internals    → DEMO breadth proxy ($ADD/$VOLD/$TICK)
//    GET /api/market/macro        → cross-asset + mega-cap + econ calendar
//    GET /api/market/kb/manifest  → the knowledge-base files shipped with the app
//    GET /api/market/watch        → the latest watch-loop snapshot (B6)
// =============================================================================
import { Router } from 'express';
import { getSession } from '../services/marketClock.js';
import { computeInternals } from '../services/internals.js';
import { getMacroContext } from '../services/macro.js';
import { kbManifest } from '../services/knowledge.js';
import { getWatchSnapshot } from '../services/watchLoop.js';

export const marketRouter = Router();

/** GET /api/market/clock — current ET session, sub-phase, flatten countdown. */
marketRouter.get('/clock', (_req, res) => {
  res.json(getSession());
});

/** GET /api/market/internals — DEMO breadth proxy (cached ~5 min). */
marketRouter.get('/internals', async (req, res, next) => {
  try {
    res.json(await computeInternals({ force: req.query.force === '1' }));
  } catch (e) { next(e); }
});

/** GET /api/market/macro — cross-asset + mega-cap + econ calendar (cached). */
marketRouter.get('/macro', async (req, res, next) => {
  try {
    res.json(await getMacroContext({ force: req.query.force === '1' }));
  } catch (e) { next(e); }
});

/** GET /api/market/kb/manifest — list the KB files shipped with the app. */
marketRouter.get('/kb/manifest', (_req, res) => {
  res.json(kbManifest());
});

/** GET /api/market/watch — the latest watch-loop snapshot (may be null early). */
marketRouter.get('/watch', (_req, res) => {
  res.json(getWatchSnapshot());
});
