// =============================================================================
//  pipeline.js — The visible 7-stage analysis run, on real futures bars.
//
//  Stages (each queued -> running -> done, with streamed log lines): 1 Price
//  data, 2 Research, 3 Strategies, 4 Risk checks, 5 Agent voting, 6 Approval,
//  7 Monitoring. There is no backtest: strategies are judged on the current
//  market and practised on the demo.
//
//  The agent uses the same run without the pauses (analyse), so its decisions
//  and yours come from identical checks.
//
//  A run is driven asynchronously with short, perceptible delays so each AI
//  step is genuinely visible. Progress is pushed to subscribers (SSE) via a
//  per-run EventEmitter. The final result is cached on the run and in the store.
// =============================================================================
import { EventEmitter } from 'node:events';
import { config, PRIMARY_FOCUS, TRADINGVIEW } from '../config.js';
import { getOHLCV } from './dataService.js';
import {
  runAgent, buildVotes, buildStrategyCards, buildResearchMap,
} from '../agents/index.js';
import { riskState, canTrade } from '../risk/riskManager.js';
import { ruleConfig, riskBudget } from '../risk/propRules.js';
import { state, nextId } from '../store/store.js';
import { audit } from '../store/audit.js';
import { computeInternals } from './internals.js';
import { getMacroContext } from './macro.js';
import { getSession } from './marketClock.js';
import { citeLabel } from './knowledge.js';
import { getMeta } from '../store/db.js';

const agentMode = () => getMeta('approvalMode') !== 'manual';

// Small helper: append a "(KB file:Lline)" citation to a stream line when the
// knowledge base has a relevant snippet, so each stage shows WHAT + WHY tied to
// the uploaded day-trading KB.
const kbTag = (topic) => {
  const c = citeLabel(topic);
  return c ? ` [KB ${c}]` : '';
};

/** @type {Map<string, object>} runId -> run record */
const runs = new Map();

const STAGE_DEFS = [
  { key: 'ingest', name: 'Price data' },
  { key: 'research', name: 'Research' },
  { key: 'strategy', name: 'Strategies' },
  { key: 'risk', name: 'Risk checks' },
  { key: 'voting', name: 'Agent voting' },
  { key: 'deploy', name: 'Approval' },
  { key: 'monitor', name: 'Monitoring' },
];

export function getRun(runId) {
  return runs.get(runId);
}

/** Start a new pipeline run. Returns the run record (with id + emitter). */
export function startRun({ symbol = PRIMARY_FOCUS, timeframe = TRADINGVIEW.defaultTimeframe, research = null } = {}) {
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

/** The agent's version: same steps, no pauses, no audit lines. Returns the result. */
export async function analyse({ symbol, timeframe }) {
  const run = {
    id: nextId('run'), symbol, timeframe, quiet: true, status: 'running',
    stages: STAGE_DEFS.map((s) => ({ ...s, status: 'queued', logs: [] })), emitter: new EventEmitter(),
  };
  await execute(run, { symbol, timeframe, research: null });
  return run.result;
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
  const d = run.quiet ? 0 : config.pipelineStepDelayMs;
  const sleep = (ms) => (ms > 0 ? new Promise((r) => setTimeout(r, ms)) : null);
  const note = (...a) => { if (!run.quiet) audit(...a); };
  const ctx = { symbol, timeframe, research, agentResults: {} };
  const agentOutputs = []; // collected agent cards for the UI

  const runAndRecord = (agentId) => {
    const res = runAgent(agentId, ctx);
    ctx.agentResults[res.id] = res;
    agentOutputs.push(res);
    return res;
  };

  note('pipeline', `Pipeline run started for ${symbol} (${timeframe})`, { runId: run.id });

  // ---- Stage 1: Data ingestion -------------------------------------------
  setStatus(run, 'ingest', 'running');
  log(run, 'ingest', `Reading ${timeframe} bars for ${symbol} from the price feed...`);
  await sleep(d);
  const data = await getOHLCV(symbol, timeframe);
  ctx.data = data;
  ctx.bars = data.bars;
  if (!data.bars.length) throw new Error('No price bars available.');
  log(run, 'ingest', `Read ${data.bars.length} finished bars. Feed: ${data.feedState}.`);
  log(run, 'ingest', data.note);
  await sleep(d / 2);
  log(run, 'ingest', 'Running market-data analysis + technical indicators...');
  runAndRecord('market_data');
  runAndRecord('indicators');
  await sleep(d / 2);
  setStatus(run, 'ingest', 'done');

  // ---- Stage 2: Research extraction --------------------------------------
  setStatus(run, 'research', 'running');
  log(run, 'research', research?.extracted ? 'Analyzing provided research...' : 'No paper provided — using built-in illustrative note...');
  await sleep(d);
  runAndRecord('research');
  log(run, 'research', `Hypothesis extracted; ${(ctx.research.rules || []).length} rule(s) identified.`);
  setStatus(run, 'research', 'done');

  // ---- Stage 3: Strategy creation ----------------------------------------
  setStatus(run, 'strategy', 'running');
  log(run, 'strategy', 'Detecting market regime...');
  await sleep(d);
  const reg = runAndRecord('regime');
  log(run, 'strategy', `Regime: ${reg.outputs.label} (this decides which setups fit).${kbTag('structure')}`);
  log(run, 'strategy', `Checking trend, breakout and mean-reversion strategies on ${symbol}...${kbTag('setups')}`);
  await sleep(d);
  const gen = runAndRecord('strategy_gen');
  log(run, 'strategy', `Generated ${gen.outputs.count} candidates.`);

  // --- Confluence context: internals (breadth), macro (cross-asset + calendar),
  //     market session. These are ASYNC fetches, so compute them here (inside the
  //     async pipeline) and attach to ctx BEFORE the synchronous confluence agent
  //     runs. This is the KB "analysis stack" feeding the 7-point checklist.
  log(run, 'strategy', `Checking whether NQ and ES agree, the news calendar and the session clock...${kbTag('internals')}`);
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
    atrTakeProfitMultiple: config.risk.atrStopMultiple * config.risk.rewardToRisk,
  };
  log(run, 'strategy', `Session ${ctx.session.session}${ctx.session.subPhase ? ' / ' + ctx.session.subPhase : ''}; `
    + `index agreement ${ctx.internals.bias || 'n/a'}; `
    + `macro ${ctx.macro.riskTilt || 'n/a'}.`);
  await sleep(d / 2);
  log(run, 'strategy', `Scoring each candidate on the KB 7-point confluence checklist...${kbTag('confluence')}`);
  const confAgent = runAndRecord('confluence');
  if (confAgent.outputs?.top) {
    log(run, 'strategy', `Highest confluence: ${confAgent.outputs.top.name} `
      + `(${confAgent.outputs.top.score}/7 → ${confAgent.outputs.top.tier.toUpperCase()} size) — ranked most-confident first.`);
  }
  setStatus(run, 'strategy', 'done');

  // ---- Stage 4: Risk checks ----------------------------------------------
  setStatus(run, 'risk', 'running');
  const rules = ruleConfig();
  const budget = riskBudget();
  const gate = canTrade();
  log(run, 'risk', `Rules: ${rules.account.label}. Up to $${budget.allowedRisk} may be risked on the next trade; daily loss limit $${rules.dailyLossLimit}, drawdown limit $${rules.maxDrawdown}.${kbTag('risk')}`);
  await sleep(d);
  runAndRecord('ranking');
  runAndRecord('execution');
  log(run, 'risk', gate.ok ? 'Risk engine ready. Size is worked out from the stop distance and dollars per point.' : gate.reason);
  setStatus(run, 'risk', 'done');

  // ---- Stage 5: Agent voting ---------------------------------------------
  setStatus(run, 'voting', 'running');
  log(run, 'voting', 'Collecting sentiment + tallying agent votes...');
  runAndRecord('sentiment');
  await sleep(d);
  const { votes, consensus } = buildVotes(ctx);
  log(run, 'voting', `Votes — ${consensus.approve} approve / ${consensus.hold} hold / ${consensus.reject} reject. Consensus ${consensus.score}% (${consensus.label}).`);
  votes.forEach((v) => note('vote', `${v.name} voted ${v.vote.toUpperCase()} (${Math.round(v.confidence * 100)}%)`, { vote: v.vote }, v.agentId));
  setStatus(run, 'voting', 'done');

  // ---- Stage 6: Deployment (to DEMO) -------------------------------------
  setStatus(run, 'deploy', 'running');
  log(run, 'deploy', agentMode() ? 'The agent checks every new 5-minute bar and approves a demo trade only when all its rules pass.' : 'Nothing opens on its own. Review a strategy to see its size, stop and checks.');
  await sleep(d);
  log(run, 'deploy', agentMode() ? 'You can still review and approve a setup yourself.' : 'Waiting for your approval.');
  setStatus(run, 'deploy', 'done');

  // ---- Stage 7: Live monitoring ------------------------------------------
  setStatus(run, 'monitor', 'running');
  log(run, 'monitor', 'Approved demo trades fill on the next 1-minute bar and appear under Demo trades.');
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
    feedState: data.feedState,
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
  state.recentRuns = [...state.recentRuns, result].slice(-12);
  if (!run.quiet) state.lastRun = result; // the agent sets it once it has picked
  note('pipeline', `Pipeline run complete for ${symbol}: ${strategies.length} strategies, consensus ${consensus.score}%`, { runId: run.id });
  run.emitter.emit('event', { type: 'done', result });
}

/** Downsample bars to timestamps + closes for charting. */
function buildSeries(bars, maxPoints = 180) {
  const step = bars.length > maxPoints ? bars.length / maxPoints : 1;
  const t = [], c = [];
  for (let i = 0; i < bars.length; i += step) {
    const b = bars[Math.floor(i)];
    t.push(new Date(b.t).toISOString());
    c.push(+b.close.toFixed(2));
  }
  return { t, c };
}
