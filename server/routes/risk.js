// =============================================================================
//  routes/risk.js — Risk state + KILL SWITCH + reset.
// =============================================================================
import { Router } from 'express';
import { riskState, killSwitch, resetRisk } from '../risk/riskManager.js';
import { integrationStatus } from '../services/secretsHelper.js';

export const riskRouter = Router();

/** GET /api/risk — current risk controls state. */
riskRouter.get('/', (_req, res) => {
  res.json(riskState());
});

/** POST /api/risk/kill — engage the KILL SWITCH (cancel demo orders, halt agents). */
riskRouter.post('/kill', (_req, res) => {
  const r = killSwitch('user');
  res.json({ ...r, risk: riskState() });
});

/** POST /api/risk/reset — re-arm risk controls (demo convenience). */
riskRouter.post('/reset', (_req, res) => {
  const r = resetRisk('user');
  res.json({ ...r, risk: riskState() });
});

/**
 * GET /api/risk/integrations — which Phase 2/3 integrations are configured.
 * Returns BOOLEANS ONLY (never secret values). All false in Phase 1.
 */
riskRouter.get('/integrations', (_req, res) => {
  res.json(integrationStatus());
});
