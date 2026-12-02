// =============================================================================
//  routes/trading.js — Approval Gate + DEMO deployment + live monitoring.
//
//  APPROVAL RULE: nothing deploys (even to DEMO) without explicit user approval.
//  The gate endpoint returns the summary + risk checks + votes; deployment only
//  happens on POST /approve. Both approvals and rejections are audited.
// =============================================================================
import { Router } from 'express';
import { state } from '../store/store.js';
import { audit } from '../store/audit.js';
import { insertApproval } from '../store/db.js';
import { riskState } from '../risk/riskManager.js';
import { deployStrategy, tick, listDeployments } from '../services/demoTrading.js';

export const tradingRouter = Router();

/**
 * GET /api/trading/gate/:strategyId — what the Approval Gate shows FIRST:
 * a summary, the risk checks, and the agent votes. (No deployment happens.)
 */
tradingRouter.get('/gate/:strategyId', (req, res) => {
  const run = state.lastRun;
  if (!run) return res.status(404).json({ error: 'No pipeline run available.' });
  const strat = run.strategies.find((s) => s.id === req.params.strategyId);
  if (!strat) return res.status(404).json({ error: 'Strategy not found in latest run.' });

  res.json({
    summary: {
      name: strat.name,
      family: strat.family,
      symbol: run.symbol,
      dataSource: run.dataSource,
      riskLevel: strat.riskLevel,
      rank: strat.rank,
      expectedReturnPct: strat.backtest.expectedReturnPct,
      maxDrawdownPct: strat.backtest.maxDrawdownPct,
      sharpe: strat.backtest.sharpe,
      overfitWarning: strat.overfitWarning,
      why: strat.why,
    },
    riskChecks: riskState(),
    votes: run.votes,
    consensus: run.consensus,
  });
});

/** POST /api/trading/approve — { strategyId, approvedBy } → deploy to DEMO. */
tradingRouter.post('/approve', (req, res) => {
  const strategyId = String(req.body?.strategyId || '');
  const approvedBy = String(req.body?.approvedBy || 'user');
  audit('approval', `APPROVED deployment of "${strategyId}"`, { strategyId }, approvedBy);
  // Durable decision ledger (in addition to the append-only audit entry above).
  insertApproval({ ts: new Date().toISOString(), strategyId, decision: 'approved', actor: approvedBy, summary: `Approved "${strategyId}"` });
  const result = deployStrategy({ strategyId, approvedBy });
  if (!result.ok) return res.status(400).json(result);
  res.json(result);
});

/** POST /api/trading/reject — { strategyId, reason } → log rejection only. */
tradingRouter.post('/reject', (req, res) => {
  const strategyId = String(req.body?.strategyId || '');
  const reason = String(req.body?.reason || 'no reason given');
  audit('approval', `REJECTED deployment of "${strategyId}" (${reason})`, { strategyId, reason }, 'user');
  // Durable decision ledger.
  insertApproval({ ts: new Date().toISOString(), strategyId, decision: 'rejected', actor: 'user', summary: reason });
  res.json({ ok: true });
});

/** POST /api/trading/tick — advance the simulated DEMO price feed one step. */
tradingRouter.post('/tick', (_req, res) => {
  res.json(tick());
});

/** GET /api/trading/positions — current demo positions + deployments. */
tradingRouter.get('/positions', (_req, res) => {
  res.json({
    deployments: listDeployments(),
    positions: state.positions,
    risk: riskState(),
  });
});
