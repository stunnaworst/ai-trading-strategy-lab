// =============================================================================
//  routes/risk.js — Risk state + KILL SWITCH + re-arm.
//  Both writes are admin-only (guardWrites in services/admin.js).
// =============================================================================
import { Router } from 'express';
import { riskState, killSwitch, rearm } from '../risk/riskManager.js';
import { cancelPending } from '../services/demoTrading.js';
import { integrationStatus } from '../services/secretsHelper.js';

export const riskRouter = Router();

/** GET /api/risk — current risk controls state. */
riskRouter.get('/', (_req, res) => {
  res.json(riskState());
});

/** POST /api/risk/kill — cancel waiting orders, close demo trades, stop entries. */
riskRouter.post('/kill', (_req, res) => {
  cancelPending('kill switch');
  const r = killSwitch('admin');
  res.json({ ...r, risk: riskState() });
});

/** POST /api/risk/reset — clear the kill switch only; other halts stay. */
riskRouter.post('/reset', (_req, res) => {
  const r = rearm('admin');
  res.json({ ...r, risk: riskState() });
});

/**
 * GET /api/risk/integrations — which Phase 2/3 integrations are configured.
 * Returns BOOLEANS ONLY (never secret values). All false in Phase 1.
 */
riskRouter.get('/integrations', (_req, res) => {
  res.json(integrationStatus());
});
