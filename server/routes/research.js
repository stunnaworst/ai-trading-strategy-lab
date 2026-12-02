// =============================================================================
//  routes/research.js — Upload a PDF or submit an arXiv/SSRN link for analysis.
//  The extracted result is stored as "pendingResearch" so the NEXT pipeline run
//  feeds it to the Research agent.
// =============================================================================
import { Router } from 'express';
import multer from 'multer';
import { ingestPdf, ingestLink } from '../services/research.js';
import { pendingResearch } from './pipeline.js';

export const researchRouter = Router();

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
