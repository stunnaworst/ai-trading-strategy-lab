// =============================================================================
//  routes/trading.js — Approval Gate, approve/reject, and the demo book.
//
//  The manual side of approval; the agent's side is services/autopilot.js. The checks
//  shown at the gate are the same ones run again on approval (buildTicket).
// =============================================================================
import { Router } from 'express';
import { state } from '../store/store.js';
import { audit } from '../store/audit.js';
import { insertApproval } from '../store/db.js';
import { riskState, practicePositions } from '../risk/riskManager.js';
import { evaluateRules } from '../risk/propRules.js';
import { buildTicket, approve, listPending } from '../services/demoTrading.js';
import { isAdmin, requireAdmin } from '../services/admin.js';

export const tradingRouter = Router();

/** GET /api/trading/gate/:strategyId — sizing, checks and votes for one trade. */
tradingRouter.get('/gate/:strategyId', requireAdmin, async (req, res, next) => {
  try {
    const t = await buildTicket(req.params.strategyId, { runId: String(req.query.run || '') || null });
    if (!t) return res.status(404).json({ error: 'Run the analysis first.' });
    const { strat, run, feed, news, rules, budget, sizing, signalLong, specCheck, blocks, warnings } = t;
    res.json({
      summary: {
        name: strat.name, family: strat.family, symbol: run.symbol, timeframe: run.timeframe,
        rank: strat.rank, why: strat.why, signalLong, confluence: strat.confluence,
      },
      sizing, budget, specCheck, blocks, warnings,
      feed: { state: feed.state, note: feed.note },
      news: { blocked: news.blockNewEntries, reason: news.reason, source: news.calendarSource },
      account: rules.snapshot?.account || null,
      votes: strat.votes, consensus: strat.consensus,
    });
  } catch (e) { next(e); }
});

const record = (strategyId, decision, summary) =>
  insertApproval({ ts: new Date().toISOString(), strategyId, decision, actor: 'admin', summary });

/** POST /api/trading/approve — { strategyId } queues a demo order. */
tradingRouter.post('/approve', async (req, res, next) => {
  try {
    const strategyId = String(req.body?.strategyId || '').slice(0, 60);
    const result = await approve({ strategyId, runId: String(req.body?.runId || '') || null, approvedBy: 'admin' });
    if (!result.ok) return res.status(400).json(result);
    record(strategyId, 'approved', `Approved "${strategyId}"`);
    res.json(result);
  } catch (e) { next(e); }
});

/** POST /api/trading/reject — { strategyId, reason } is logged, nothing else. */
tradingRouter.post('/reject', (req, res) => {
  const strategyId = String(req.body?.strategyId || '').slice(0, 60);
  const reason = String(req.body?.reason || 'no reason given').slice(0, 200);
  audit('approval', `REJECTED "${strategyId}" (${reason})`, { strategyId }, 'admin');
  record(strategyId, 'rejected', reason);
  res.json({ ok: true });
});

/** GET /api/trading/positions — demo book. The live price is for the admin only. */
tradingRouter.get('/positions', (req, res) => {
  const admin = isAdmin(req);
  const positions = practicePositions().map((p) => ({ ...p, lastPrice: admin || p.status === 'closed' ? p.lastPrice : null }));
  res.set('Cache-Control', 'no-store').json({
    positions, pending: listPending(), risk: riskState(), rules: evaluateRules(),
    earlierTrades: state.positions.length - positions.length,
  });
});
