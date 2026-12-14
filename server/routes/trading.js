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
import { deployStrategy, tick, listDeployments, evaluateSyntheticEntry } from '../services/demoTrading.js';
import { preTradeCheck } from '../risk/propRules.js';
import { evaluateNewsGuard } from '../services/newsGuard.js';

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
    // News-guard gate (skill Step 1) — a HARD block on new demo entries, shown
    // here so the user sees it BEFORE approving. The actual block is enforced in
    // deployStrategy(). Basis is ILLUSTRATIVE/APPROXIMATE, not a real red-folder feed.
    newsGuard: (() => {
      const ng = evaluateNewsGuard();
      return {
        tradeAllowed: ng.tradeAllowed,          // 'YES' | 'NO'
        blockNewEntries: ng.blockNewEntries,
        reason: ng.reason,
        window: ng.window,
        events: ng.events,
        basis: ng.basis,
      };
    })(),
    // The run's data-source honesty label. A SYNTHETIC run is no longer refused
    // outright: deployStrategy() applies a CONDITIONAL rule (synthetic analysis vs
    // news direction, falling back to chart confluence). We preview that decision
    // here so the gate can warn before approval.
    dataGuard: (() => {
      if (run.dataSource !== 'synthetic') {
        return { dataSource: run.dataSource, willBlock: false, note: 'Run used REAL (Yahoo) data.' };
      }
      const syn = evaluateSyntheticEntry(run, strat);
      return {
        dataSource: 'synthetic',
        willBlock: !syn.allow,
        synthDir: syn.synthDir,
        newsDir: syn.newsDir,
        confluence: syn.confluence,
        note: `SYNTHETIC (fallback) data — ${syn.allow ? 'ALLOWED' : 'will be REFUSED'}: ${syn.reason}`,
      };
    })(),
    // Prop-rule pre-checks so approval is informed: this trade's risk vs the
    // daily-loss remaining / trailing-drawdown cushion / consistency impact,
    // plus any hard blocks (no-hedging, already-breached) — all demo-enforced.
    propChecks: (() => {
      const risk = run.indicators?.price && run.indicators?.atr14
        ? state.risk.equity * 0.02 : 0; // approx risk-per-trade ($) for the warning
      const pre = preTradeCheck({ side: 'long', symbol: run.symbol, riskAmount: risk });
      return {
        ok: pre.ok,
        blocks: pre.blocks,
        warnings: pre.warnings,
        account: pre.snapshot?.account || null,
        trailingCushion: pre.snapshot?.trailingDrawdown?.cushion ?? null,
        dailyLossRemaining: pre.snapshot?.dailyLossLimit?.remaining ?? null,
        consistency: pre.snapshot?.consistency?.note || null,
      };
    })(),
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
