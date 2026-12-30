// =============================================================================
//  routes/index.js — Mounts all API routers under /api.
// =============================================================================
import { Router } from 'express';
import { dataRouter } from './data.js';
import { pipelineRouter } from './pipeline.js';
import { researchRouter } from './research.js';
import { tradingRouter } from './trading.js';
import { riskRouter } from './risk.js';
import { auditRouter } from './audit.js';
import { marketRouter } from './market.js';
import { accountsRouter } from './accounts.js';
import { ingestionRouter } from './ingestion.js';
import { agentsRouter } from './agents.js';
import { journalRouter } from './journal.js';
import { adminRouter } from './admin.js';
import { agentRouter } from './agent.js';
import { tradingviewRouter } from './tradingview.js';

export const apiRouter = Router();

apiRouter.get('/health', (_req, res) => res.json({ ok: true, phase: 1, mode: 'demo' }));

apiRouter.use('/', dataRouter);              // /api/universe, /api/ohlcv (admin)
apiRouter.use('/pipeline', pipelineRouter);  // /api/pipeline/*
apiRouter.use('/research', researchRouter);  // /api/research/*
apiRouter.use('/trading', tradingRouter);    // /api/trading/*
apiRouter.use('/risk', riskRouter);          // /api/risk/*
apiRouter.use('/audit', auditRouter);        // /api/audit
apiRouter.use('/market', marketRouter);      // /api/market/* (clock, internals, macro, kb, watch)
apiRouter.use('/accounts', accountsRouter);  // /api/accounts/* (profiles, prop rules, NT preview)
apiRouter.use('/ingestion', ingestionRouter); // /api/ingestion/* (Layer 1 market-news-ingestion: read-only status + items)
apiRouter.use('/agents', agentsRouter);      // /api/agents/* (agent ecosystem: messages, blackboard, state — read-only, inform-only)
apiRouter.use('/agent', agentRouter);        // /api/agent/* (who approves trades, what the agent is doing)
apiRouter.use('/journal', journalRouter);    // /api/journal/* (daily trading journal — read-only, real data only)
apiRouter.use('/admin', adminRouter);        // /api/admin/* (sign in, sign out, change password)
apiRouter.use('/tradingview', tradingviewRouter); // /api/tradingview/* (price webhook, feed status, setup)
