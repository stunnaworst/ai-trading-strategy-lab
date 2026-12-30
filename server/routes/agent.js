// =============================================================================
//  routes/agent.js — the approving agent (services/autopilot.js).
//    GET  /api/agent/status  what it is doing and why (no prices, so public)
//    POST /api/agent/mode    { mode: 'agent' | 'manual' }, admin only
// =============================================================================
import { Router } from 'express';
import { agentStatus, setApprovalMode } from '../services/autopilot.js';

export const agentRouter = Router();

agentRouter.get('/status', (_req, res) => res.set('Cache-Control', 'no-store').json(agentStatus()));
agentRouter.post('/mode', (req, res, next) => {
  try { setApprovalMode(String(req.body?.mode || '')); res.json(agentStatus()); } catch (e) { next(e); }
});
