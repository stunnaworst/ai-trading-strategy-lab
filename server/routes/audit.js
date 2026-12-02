// =============================================================================
//  routes/audit.js — Read the append-only audit trail.
// =============================================================================
import { Router } from 'express';
import { getAudit } from '../store/audit.js';

export const auditRouter = Router();

/** GET /api/audit?newestFirst=true&limit=200 */
auditRouter.get('/', (req, res) => {
  const newestFirst = req.query.newestFirst === 'true';
  const limit = Math.min(Number(req.query.limit) || 500, 2000);
  const entries = getAudit(newestFirst).slice(0, limit);
  res.json({ count: entries.length, entries });
});
