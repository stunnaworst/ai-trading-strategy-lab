// =============================================================================
//  routes/accounts.js — whose rules the demo follows. No credentials, ever.
//
//    GET  /api/accounts                       every account + the active one
//    POST /api/accounts                       add a challenge or live account
//    POST /api/accounts/activate              { id } follow it on the demo
//    POST /api/accounts/remove                { id } hide it
//    POST /api/accounts/restart-practice      restart the demo balance
//    GET  /api/accounts/rules-status          live rule status
//    GET  /api/accounts/ninjatrader/preview   DRY-RUN order text (nothing sent)
//  Writes are admin-only (guardWrites in services/admin.js).
// =============================================================================
import { Router } from 'express';
import { listAccounts, getActiveAccount, addAccount, archiveAccount } from '../services/accounts.js';
import { evaluateRules, resetPractice } from '../risk/propRules.js';
import { useAccountOnDemo, listPending } from '../services/demoTrading.js';
import { contractSpec } from '../services/contracts.js';
import { buildOifPreview, resolveFrontMonth } from '../integrations/ninjatrader.js';
import { CONNECTION_REALITY } from '../integrations/tradeify.js';

export const accountsRouter = Router();

/** Run an action; its refusals ("close the trade first") are 400s, not crashes. */
const attempt = (fn) => (req, res) => {
  try { res.json(fn(req)); } catch (e) { res.status(400).json({ error: e.message }); }
};

accountsRouter.get('/', (_req, res) => {
  res.json({ accounts: listAccounts(), active: getActiveAccount(), connection: CONNECTION_REALITY });
});

accountsRouter.post('/', (req, res) => {
  const r = addAccount(req.body || {});
  res.status(r.ok ? 200 : 400).json(r);
});
accountsRouter.post('/activate', attempt((req) => ({ active: useAccountOnDemo(req.body?.id) })));
accountsRouter.post('/remove', attempt((req) => { archiveAccount(req.body?.id); return { ok: true }; }));
accountsRouter.post('/restart-practice', attempt(() => {
  if (listPending().length) throw new Error('An approved order is still waiting to fill.');
  resetPractice(getActiveAccount().accountSize);
  return { ok: true };
}));

accountsRouter.get('/rules-status', (_req, res) => res.json(evaluateRules()));

accountsRouter.get('/ninjatrader/preview', (req, res) => {
  const symbol = String(req.query.symbol || 'MNQ').toUpperCase();
  const qty = Number(req.query.qty || 1);
  if (!contractSpec(symbol)) return res.status(400).json({ error: 'Choose NQ, MNQ, ES or MES.' });
  if (!Number.isInteger(qty) || qty < 1 || qty > 1000) return res.status(400).json({ error: 'Quantity must be a whole number.' });
  res.json(buildOifPreview({
    symbol, side: req.query.side === 'short' ? 'short' : 'long', qty,
    account: 'SIM (not connected)', strategyName: null,
  }));
});
accountsRouter.get('/ninjatrader/contract', (req, res) => {
  res.json(resolveFrontMonth(String(req.query.root || 'NQ').toUpperCase()));
});
