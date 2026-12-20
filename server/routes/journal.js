// =============================================================================
//  routes/journal.js — Daily trading journal (read-only; real data only).
//    GET /api/journal/today        → today's ET-day journal (JSON + markdown)
//    GET /api/journal/day/:date    → a specific ET day (YYYY-MM-DD)
//    GET /api/journal/today.md     → today's journal as raw markdown (download)
// =============================================================================
import { Router } from 'express';
import { buildDailyJournal } from '../services/journal.js';

export const journalRouter = Router();

journalRouter.get('/today', (_req, res) => {
  try { res.json(buildDailyJournal()); }
  catch (err) { res.status(500).json({ ok: false, error: String(err && err.message || err) }); }
});

journalRouter.get('/day/:date', (req, res) => {
  const date = String(req.params.date || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return res.status(400).json({ ok: false, error: 'date must be YYYY-MM-DD' });
  }
  try { res.json(buildDailyJournal(date)); }
  catch (err) { res.status(500).json({ ok: false, error: String(err && err.message || err) }); }
});

journalRouter.get('/today.md', (_req, res) => {
  try {
    const j = buildDailyJournal();
    res.type('text/markdown').send(j.markdown);
  } catch (err) { res.status(500).json({ ok: false, error: String(err && err.message || err) }); }
});
