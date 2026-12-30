// =============================================================================
//  routes/pipeline.js — Start a pipeline run, stream it via SSE, fetch results.
//  Admin only: results contain TradingView prices licensed to the owner.
// =============================================================================
import { Router } from 'express';
import { startRun, getRun } from '../services/pipeline.js';
import { state } from '../store/store.js';
import { TRADINGVIEW, PRIMARY_FOCUS } from '../config.js';
import { contractSpec } from '../services/contracts.js';
import { readiness } from '../services/dataService.js';
import { requireAdmin } from '../services/admin.js';

export const pipelineRouter = Router();

// Holds research extracted via /api/research so the next run can use it.
export const pendingResearch = { current: null };

/** POST /api/pipeline/run — start a run; returns { runId }. */
pipelineRouter.post('/run', async (req, res) => {
  const symbol = String(req.body?.symbol || PRIMARY_FOCUS).toUpperCase();
  const timeframe = String(req.body?.timeframe || TRADINGVIEW.defaultTimeframe);
  if (!contractSpec(symbol)) return res.status(400).json({ error: 'Choose NQ, MNQ, ES or MES.' });
  if (!TRADINGVIEW.timeframes[timeframe]) return res.status(400).json({ error: 'Choose a listed timeframe.' });
  const ready = await readiness(symbol, timeframe);
  if (!ready.ok) return res.status(409).json(ready);
  const run = startRun({ symbol, timeframe, research: pendingResearch.current });
  res.json({ runId: run.id, symbol, timeframe });
});

/**
 * GET /api/pipeline/stream/:runId — Server-Sent Events stream of pipeline
 * progress (stage status + log lines + final result).
 */
pipelineRouter.get('/stream/:runId', requireAdmin, (req, res) => {
  const run = getRun(req.params.runId);
  if (!run) return res.status(404).json({ error: 'Run not found' });

  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no', // disable proxy buffering for SSE
  });
  res.flushHeaders?.();

  const send = (payload) => res.write(`data: ${JSON.stringify(payload)}\n\n`);

  // Replay current state so late subscribers see progress already made.
  send({ type: 'snapshot', stages: run.stages, status: run.status });
  if (run.status === 'done' && run.result) send({ type: 'done', result: run.result });

  const onEvent = (evt) => {
    send(evt);
    if (evt.type === 'done' || evt.type === 'error') {
      // Give the client a moment, then close.
      setTimeout(() => res.end(), 50);
    }
  };
  run.emitter.on('event', onEvent);

  req.on('close', () => run.emitter.off('event', onEvent));
});

/** GET /api/pipeline/last — the most recent completed run result. */
pipelineRouter.get('/last', requireAdmin, (_req, res) => {
  if (!state.lastRun) return res.status(404).json({ error: 'No run yet' });
  res.json(state.lastRun);
});
