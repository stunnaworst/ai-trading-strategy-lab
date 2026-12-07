// =============================================================================
//  routes/accounts.js — Accounts & Prop Rules API (D9–D12). CONFIG ONLY.
//
//    GET  /api/accounts                → all profiles + the active one
//    GET  /api/accounts/presets        → Tradeify tiers/plans/rules for the form
//    POST /api/accounts                → create/update a Tradeify profile (no creds)
//    POST /api/accounts/activate       → { id } activate a profile for enforcement
//    GET  /api/accounts/rules-status    → live prop-rule status (demo-enforced)
//    POST /api/accounts/rules-reset     → reset HWM / fail flag (demo convenience)
//    GET  /api/accounts/ninjatrader/preview?symbol&side&qty → DRY-RUN OIF preview
//    GET  /api/accounts/tradeify         → Tradeify rule summary + connection reality
// =============================================================================
import { Router } from 'express';
import {
  listAccounts, getActiveAccount, activateAccount, upsertTradeifyProfile,
  TIERS, PLANS, TRADEIFY_RULES,
} from '../services/accounts.js';
import { evaluateRules, resetPropRules } from '../risk/propRules.js';
import { buildOifPreview, resolveFrontMonth } from '../integrations/ninjatrader.js';
import { tradeifyRuleSummary } from '../integrations/tradeify.js';

export const accountsRouter = Router();

accountsRouter.get('/', (_req, res) => {
  res.json({ accounts: listAccounts(), active: getActiveAccount() });
});

accountsRouter.get('/presets', (_req, res) => {
  res.json({ tiers: TIERS, plans: PLANS, rules: TRADEIFY_RULES });
});

accountsRouter.post('/', (req, res, next) => {
  try { res.json(upsertTradeifyProfile(req.body || {})); } catch (e) { next(e); }
});

accountsRouter.post('/activate', (req, res, next) => {
  try { res.json({ active: activateAccount(req.body?.id) }); }
  catch (e) { res.status(400).json({ error: e.message }); }
});

accountsRouter.get('/rules-status', (_req, res, next) => {
  try { res.json(evaluateRules()); } catch (e) { next(e); }
});

accountsRouter.post('/rules-reset', (_req, res, next) => {
  try { res.json(resetPropRules()); } catch (e) { next(e); }
});

accountsRouter.get('/ninjatrader/preview', (req, res, next) => {
  try {
    const { symbol = 'NQ', side = 'long', qty } = req.query;
    res.json(buildOifPreview({
      symbol, side, qty: qty ? Number(qty) : 1,
      account: 'TRADEIFY-SIM (not connected)',
      strategyName: req.query.strategy || null,
    }));
  } catch (e) { next(e); }
});

accountsRouter.get('/ninjatrader/contract', (req, res) => {
  res.json(resolveFrontMonth(String(req.query.root || 'NQ').toUpperCase()));
});

accountsRouter.get('/tradeify', (_req, res) => {
  res.json(tradeifyRuleSummary());
});
