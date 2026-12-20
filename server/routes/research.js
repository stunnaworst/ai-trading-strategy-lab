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
import { learnedInteractions } from '../services/interactionLearner.js';
import { PRIMARY_FOCUS } from '../config.js';

export const researchRouter = Router();

/**
 * GET /api/research/cross-input — READ-ONLY cross-input interaction FOUNDATION.
 * Returns the labelled monitoring-scaffold watchlist for a focus instrument
 * (default MNQ — program primary focus; the NQ complex we trade) plus the source-registry + graph summaries. Reuses the current
 * watch-loop news-guard snapshot (no refetch) when available. Does NOT touch any
 * trading/gate behavior. Fails closed. Not financial advice.
 *
 *   ?focus=MNQ  choose the focus instrument (default MNQ — the NQ complex we trade)
 */
researchRouter.get('/cross-input', (req, res) => {
  const focus = String(req.query.focus || PRIMARY_FOCUS).trim().toUpperCase();
  // Reuse the latest watch snapshot's news-guard state instead of re-evaluating.
  let newsGuard = null;
  try { newsGuard = getWatchSnapshot()?.newsGuard || null; } catch { newsGuard = null; }
  const watchlist = buildCrossInputWatchlist({ focus, newsGuard });
  res.json({
    ok: watchlist.ok !== false,
    kind: 'cross-input-foundation',
    honestyLabels: ['ILLUSTRATIVE', 'DEMO', 'REAL', 'ADAPTER_PENDING'],
    monitor: watchlist,
    // Phase 2, Step 1: MEASURED agreement rates from REAL observed co-moves,
    // WARMING_UP-gated until enough distinct trading days accumulate. Fails closed.
    learning: safeLearned(),
    sources: { summary: registrySummary(), catalog: SOURCES },
    graph: graphSummary(),
    persistence: {
      relationshipEdges: safeCount(countRelationshipEdges),
      interactionObservations: safeCount(countInteractionObservations),
      note: 'Edges seeded from ILLUSTRATIVE priors; observations now accumulate from REAL cross-input co-moves (Phase 2).',
    },
    disclaimer: 'Foundation priors + Phase-2 observed-learning layer (WARMING_UP until data accumulates). Not financial advice.',
  });
});

/** Count helper that never throws (DB may be mid-init). */
function safeCount(fn) { try { return fn(); } catch { return null; } }

/** Learned-layer helper that never throws (returns a labelled degraded object). */
function safeLearned() {
  try { return learnedInteractions(); }
  catch (e) { return { ok: false, status: 'DEGRADED', error: e.message, learned: [], warming: [] }; }
}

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
