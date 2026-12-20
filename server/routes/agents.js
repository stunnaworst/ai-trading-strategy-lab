// =============================================================================
//  routes/agents.js — read-only API for the agent ecosystem (coordination fabric).
//
//    GET /api/agents/messages   → recent agent-bus messages (?since=&limit=)
//    GET /api/agents/blackboard → the current shared world-model snapshot
//    GET /api/agents/state      → combined { blackboard, recent, counts }
//
//  All responses carry honesty labels. Everything is INFORM-ONLY and safe to
//  poll. Not financial advice.
// =============================================================================
import { Router } from 'express';
import { getEcosystemState, getRecentMessages, getBlackboard } from '../services/agents/ecosystem.js';

export const agentsRouter = Router();

/** GET /api/agents/messages — recent labelled agent messages (newest first). */
agentsRouter.get('/messages', (req, res) => {
  const since = req.query.since != null ? Number(req.query.since) : undefined;
  const limit = Math.min(Number(req.query.limit) || 60, 300);
  res.json(getRecentMessages({ since, limit }));
});

/** GET /api/agents/blackboard — current consolidated world model. */
agentsRouter.get('/blackboard', (_req, res) => {
  res.json(getBlackboard());
});

/** GET /api/agents/state — combined ecosystem view for the UI. */
agentsRouter.get('/state', (req, res) => {
  const since = req.query.since != null ? Number(req.query.since) : undefined;
  const limit = Math.min(Number(req.query.limit) || 60, 300);
  res.json(getEcosystemState({ since, limit }));
});
