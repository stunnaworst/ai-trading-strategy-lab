// =============================================================================
//  pipeline.js — The visible 8-stage pipeline orchestrator.
//
//  Stages (ordered, each with status queued -> running -> done and streamed
//  log lines): 1 Data ingestion, 2 Research extraction, 3 Strategy creation,
//  4 Backtesting, 5 Risk checks, 6 Agent voting, 7 Deployment (to DEMO),
//  8 Live monitoring.
//
//  A run is driven asynchronously with short, perceptible delays so each AI
//  step is genuinely visible. Progress is pushed to subscribers (SSE) via a
//  per-run EventEmitter. The final result is cached on the run and in the store.
// =============================================================================
import { EventEmitter } from 'node:events';
import { config } from '../config.js';
import { getOHLCV } from './dataService.js';
import {
  runAgent, buildVotes, buildStrategyCards, buildResearchMap,
} from '../agents/index.js';
import { riskState } from '../risk/riskManager.js';
import { state, nextId } from '../store/store.js';
import { audit } from '../store/audit.js';
import { computeInternals } from './internals.js';
import { getMacroContext } from './macro.js';
import { getSession } from './marketClock.js';
import { citeLabel } from './knowledge.js';

// Small helper: append a "(KB file:Lline)" citation to a stream line when the
// knowledge base has a relevant snippet, so each stage shows WHAT + WHY tied to
// the uploaded day-trading KB.
const kbTag = (topic) => {
  const c = citeLabel(topic);
  return c ? ` [KB ${c}]` : '';
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** @type {Map<string, object>} runId -> run record */
const runs = new Map();

const STAGE_DEFS = [
  { key: 'ingest', name: 'Data ingestion' },
  { key: 'research', name: 'Research extraction' },
  { key: 'strategy', name: 'Strategy creation' },
  { key: 'backtest', name: 'Backtesting' },
  { key: 'risk', name: 'Risk checks' },
  { key: 'voting', name: 'Agent voting' },
  { key: 'deploy', name: 'Deployment (to DEMO)' },
  { key: 'monitor', name: 'Live monitoring' },
];

export function getRun(runId) {
  return runs.get(runId);
}

/** Start a new pipeline run. Returns the run record (with id + emitter). */
export function startRun({ symbol = 'AAPL', timeframe = 'daily', research = null } = {}) {
  const id = nextId('run');
  const stages = STAGE_DEFS.map((s) => ({ ...s, status: 'queued', logs: [] }));
  const emitter = new EventEmitter();
  const run = {
    id, symbol, timeframe,
    status: 'running',
    startedAt: new Date().toISOString(),
    stages, emitter, result: null, error: null,
  };
  runs.set(id, run);
  // Kick off asynchronously; do not await.
  execute(run, { symbol, timeframe, research }).catch((err) => {
    run.status = 'error';
    run.error = err.message;
    emitter.emit('event', { type: 'error', message: err.message });
  });
  return run;
}

/** Internal: emit a log line on a stage and push to subscribers. */
function log(run, stageKey, line) {
  const stage = run.stages.find((s) => s.key === stageKey);
  const entry = { ts: new Date().toISOString(), line };
  stage.logs.push(entry);
  run.emitter.emit('event', { type: 'log', stage: stageKey, entry });
}

function setStatus(run, stageKey, status) {
  const stage = run.stages.find((s) => s.key === stageKey);
  stage.status = status;
  run.emitter.emit('event', { type: 'stage', stage: stageKey, status });
}

/** The main staged execution. Mutates ctx as agents run. */
async function execute(run, { symbol, timeframe, research }) {
  const d = config.pipelineStepDelayMs;
  const ctx = { symbol, timeframe, research, agentResults: {} };
  const agentOutputs = []; // collected agent cards for the UI

  const runAndRecord = (agentId) => {
    const res = runAgent(agentId, ctx);
    ctx.agentResults[res.id] = res;
    agentOutputs.push(res);
    return res;
  };

  audit('pipeline', `Pipeline run started for ${symbol} (${timeframe})`, { runId: run.id });

  // ---- Stage 1: Data ingestion -------------------------------------------
  setStatus(run, 'ingest', 'running');
  log(run, 'ingest', `Requesting ${timeframe} OHLCV for ${symbol}…`);
  await sleep(d);
  const data = await getOHLCV(symbol, timeframe);
  ctx.data = data;
  ctx.bars = data.bars;
  log(run, 'ingest', `Received ${data.bars.length} bars from ${data.dataSource.toUpperCase()}${data.dataSource === 'synthetic' ? ' (SYNTHETIC fallback)' : ''}.`);
  if (data.note) log(run, 'ingest', `Note: ${data.note}`);
  await sleep(d / 2);
  log(run, 'ingest', 'Running market-data analysis + technical indicators…');
  runAndRecord('market_data');
  runAndRecord('indicators');
  await sleep(d / 2);
  setStatus(run, 'ingest', 'done');

  // ---- Stage 2: Research extraction --------------------------------------
  setStatus(run, 'research', 'running');
  log(run, 'research', research?.extracted ? 'Analyzing provided research…' : 'No paper provided — using built-in illustrative note…');
  await sleep(d);
  runAndRecord('research');
  log(run, 'research', `Hypothesis extracted; ${(ctx.research.rules || []).length} rule(s) identified.`);
  setStatus(run, 'research', 'done');

  // ---- Stage 3: Strategy creation ----------------------------------------
  setStatus(run, 'strategy', 'running');
  log(run, 'strategy', 'Detecting market regime…');
  await sleep(d);
  const reg = runAndRecord('regime');
  log(run, 'strategy', `Regime: ${reg.outputs.label} (trend-vs-range drives which NASDAQ setups apply).${kbTag('structure')}`);
  log(run, 'strategy', `Generating NASDAQ/NQ candidate setups (ORB, VWAP reclaim, 9/20-EMA pullback, failed-breakout trap, mean-reversion)…${kbTag('setups')}`);
  await sleep(d);
  const gen = runAndRecord('strategy_gen');
  log(run, 'strategy', `Generated ${gen.outputs.count} candidates.`);

  // --- Confluence context: internals (breadth), macro (cross-asset + calendar),
  //     market session. These are ASYNC fetches, so compute them here (inside the
  //     async pipeline) and attach to ctx BEFORE the synchronous confluence agent
  //     runs. This is the KB "analysis stack" feeding the 7-point checklist.
  log(run, 'strategy', `Gathering confluence context — breadth internals, macro cross-asset, market clock…${kbTag('internals')}`);
  ctx.session = getSession();
  try {
    [ctx.internals, ctx.macro] = await Promise.all([computeInternals(), getMacroContext()]);
  } catch (err) {
    log(run, 'strategy', `⚠ Confluence context partial (${err.message}); scoring with what is available.`);
    ctx.internals = ctx.internals || {};
    ctx.macro = ctx.macro || {};
  }
  ctx.riskPolicy = {
    atrStopMultiple: config.risk.atrStopMultiple,
    atrTakeProfitMultiple: config.risk.atrTakeProfitMultiple,
  };
  log(run, 'strategy', `Session ${ctx.session.session}${ctx.session.subPhase ? ' / ' + ctx.session.subPhase : ''}; `
    + `breadth ${ctx.internals.bias || 'n/a'} (${ctx.internals.dataSource || 'n/a'}); `
    + `macro ${ctx.macro.riskTilt || 'n/a'}.`);
  await sleep(d / 2);
  log(run, 'strategy', `Scoring each candidate on the KB 7-point confluence checklist…${kbTag('confluence')}`);
  const confAgent = runAndRecord('confluence');
  if (confAgent.outputs?.top) {
    log(run, 'strategy', `Highest confluence: ${confAgent.outputs.top.name} `
      + `(${confAgent.outputs.top.score}/7 → ${confAgent.outputs.top.tier.toUpperCase()} size) — ranked most-confident first.`);
  }
  setStatus(run, 'strategy', 'done');

  // ---- Stage 4: Backtesting ----------------------------------------------
  setStatus(run, 'backtest', 'running');
  log(run, 'backtest', 'Running vectorized backtests with fees + slippage…');
  await sleep(d);
  runAndRecord('backtest');
  log(run, 'backtest', 'Walk-forward, out-of-sample split, and parameter sweep complete.');
  const flagged = (ctx.backtests || []).filter((b) => b.overfitWarning).length;
  if (flagged) log(run, 'backtest', `⚠ ${flagged} strategy(ies) flagged for overfitting risk.`);
  await sleep(d / 2);
  setStatus(run, 'backtest', 'done');

  // ---- Stage 5: Risk checks ----------------------------------------------
  setStatus(run, 'risk', 'running');
  const rs = riskState();
  log(run, 'risk', `Risk policy: ${rs.riskPerTradePct}% per trade, ATR×${rs.atrStopMultiple} stop, daily loss limit ${rs.dailyLossLimitPct}%.${kbTag('risk')}`);
  await sleep(d);
  runAndRecord('ranking');
  runAndRecord('execution');
  log(run, 'risk', `Risk engine: ${rs.halted ? `HALTED (${rs.haltReason})` : 'armed & ready'}. Position sizing computed from ATR.`);
  setStatus(run, 'risk', 'done');

  // ---- Stage 6: Agent voting ---------------------------------------------
  setStatus(run, 'voting', 'running');
  log(run, 'voting', 'Collecting sentiment + tallying agent votes…');
  runAndRecord('sentiment');
  await sleep(d);
  const { votes, consensus } = buildVotes(ctx);
  log(run, 'voting', `Votes — ${consensus.approve} approve / ${consensus.hold} hold / ${consensus.reject} reject. Consensus ${consensus.score}% (${consensus.label}).`);
  votes.forEach((v) => audit('vote', `${v.name} voted ${v.vote.toUpperCase()} (${Math.round(v.confidence * 100)}%)`, { vote: v.vote }, v.agentId));
  setStatus(run, 'voting', 'done');

  // ---- Stage 7: Deployment (to DEMO) -------------------------------------
  setStatus(run, 'deploy', 'running');
  log(run, 'deploy', 'Preparing deployment package… DEMO deployment requires EXPLICIT user approval.');
  await sleep(d);
  log(run, 'deploy', 'Awaiting approval at the Approval Gate (summary + risk checks + votes shown there).');
  setStatus(run, 'deploy', 'done');

  // ---- Stage 8: Live monitoring ------------------------------------------
  setStatus(run, 'monitor', 'running');
  log(run, 'monitor', 'Monitoring channel ready. Approved strategies will stream DEMO positions here.');
  await sleep(d / 2);
  setStatus(run, 'monitor', 'done');

  // ---- Assemble final result ---------------------------------------------
  const strategies = buildStrategyCards(ctx);
  const researchMap = buildResearchMap(ctx);
  const result = {
    runId: run.id,
    symbol, timeframe,
    dataSource: data.dataSource,
    dataNote: data.note,
    fetchedAt: data.fetchedAt,
    agents: agentOutputs,
    strategies,
    ranking: ctx.ranking,
    votes, consensus,
    researchMap,
    research: ctx.research,
    regime: ctx.regime,
    sentiment: { label: ctx.sentiment.label, composite: ctx.sentiment.composite },
    // Confluence context (KB 7-point checklist inputs) surfaced for the UI.
    session: ctx.session,
    internals: ctx.internals,
    macro: ctx.macro,
    confluenceById: ctx.confluenceById,
    indicators: ctx.indicators.latest,
    // Series for charts (downsampled timestamps + closes).
    series: buildSeries(ctx.bars),
    risk: riskState(),
    finishedAt: new Date().toISOString(),
  };
  run.result = result;
  run.status = 'done';
  state.lastRun = result;
  audit('pipeline', `Pipeline run complete for ${symbol}: ${strategies.length} strategies, consensus ${consensus.score}%`, { runId: run.id });
  run.emitter.emit('event', { type: 'done', result });
}

/** Downsample bars to timestamps + closes for charting. */
function buildSeries(bars, maxPoints = 180) {
  const step = bars.length > maxPoints ? bars.length / maxPoints : 1;
  const t = [], c = [];
  for (let i = 0; i < bars.length; i += step) {
    const b = bars[Math.floor(i)];
    t.push(new Date(b.t).toISOString().slice(0, 10));
    c.push(+b.close.toFixed(2));
  }
  return { t, c };
}
