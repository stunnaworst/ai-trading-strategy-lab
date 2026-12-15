// =============================================================================
//  routes/research.js — Upload a PDF or submit an arXiv/SSRN link for analysis.
//  The extracted result is stored as "pendingResearch" so the NEXT pipeline run
//  feeds it to the Research agent.
// =============================================================================
import { Router } from 'express';
import multer from 'multer';
import { ingestPdf, ingestLink } from '../services/research.js';
import { pendingResearch } from './pipeline.js';
import { buildCrossInputWatchlist } from '../services/crossInputMonitor.js';
import { getWatchSnapshot } from '../services/watchLoop.js';
import { registrySummary, SOURCES } from '../services/sourceRegistry.js';
import { graphSummary } from '../services/relationshipGraph.js';
import { countRelationshipEdges, countInteractionObservations } from '../store/db.js';

export const researchRouter = Router();

/**
 * GET /api/research/cross-input — READ-ONLY cross-input interaction FOUNDATION.
 * Returns the labelled monitoring-scaffold watchlist for a focus instrument
 * (default NQ) plus the source-registry + graph summaries. Reuses the current
 * watch-loop news-guard snapshot (no refetch) when available. Does NOT touch any
 * trading/gate behavior. Fails closed. Not financial advice.
 *
 *   ?focus=NQ   choose the focus instrument (default NQ)
 */
researchRouter.get('/cross-input', (req, res) => {
  const focus = String(req.query.focus || 'NQ').trim().toUpperCase();
  // Reuse the latest watch snapshot's news-guard state instead of re-evaluating.
  let newsGuard = null;
  try { newsGuard = getWatchSnapshot()?.newsGuard || null; } catch { newsGuard = null; }
  const watchlist = buildCrossInputWatchlist({ focus, newsGuard });
  res.json({
    ok: watchlist.ok !== false,
    kind: 'cross-input-foundation',
    honestyLabels: ['ILLUSTRATIVE', 'DEMO', 'REAL', 'ADAPTER_PENDING'],
    monitor: watchlist,
    sources: { summary: registrySummary(), catalog: SOURCES },
    graph: graphSummary(),
    persistence: {
      relationshipEdges: safeCount(countRelationshipEdges),
      interactionObservations: safeCount(countInteractionObservations),
      note: 'Edges seeded from ILLUSTRATIVE priors; observations empty until the future engine runs.',
    },
    disclaimer: 'Foundation/seed layer — hand-seeded priors, no observed history. Not financial advice.',
  });
});

/** Count helper that never throws (DB may be mid-init). */
function safeCount(fn) { try { return fn(); } catch { return null; } }

// Keep uploads in memory (small papers); 15MB cap.
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 15 * 1024 * 1024 } });

/** POST /api/research/upload — multipart PDF upload (field name: "paper"). */
researchRouter.post('/upload', upload.single('paper'), async (req, res) => {
  if (!req.file) return res.status(400).json({ ok: false, error: 'No file uploaded (field "paper").' });
  const result = await ingestPdf(req.file.buffer, req.file.originalname);
  if (result.ok) pendingResearch.current = result;
  res.json(result);
});

/** POST /api/research/link — { url } arXiv/SSRN/abstract link. */
researchRouter.post('/link', async (req, res) => {
  const url = String(req.body?.url || '').trim();
  if (!url) return res.status(400).json({ ok: false, error: 'Missing "url".' });
  const result = await ingestLink(url);
  if (result.ok) pendingResearch.current = result;
  res.json(result);
});

/** POST /api/research/clear — forget any pending research (use built-in sample). */
researchRouter.post('/clear', (_req, res) => {
  pendingResearch.current = null;
  res.json({ ok: true });
});
