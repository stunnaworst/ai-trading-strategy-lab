// =============================================================================
//  agents/index.js — Agent registry + orchestration helpers.
//
//  Exposes:
//   - AGENTS: the ordered list of agent modules.
//   - runAgent(id, ctx): run one agent, returning its structured result.
//   - buildVotes(ctx): derive each agent's vote on the top strategy + consensus.
//   - buildStrategyCards(ctx): merge candidate + ranking into cards.
//   - buildResearchMap(ctx): nodes/edges linking research -> strategies.
//
//  The pipeline module (services/pipeline.js) drives these stage-by-stage and
//  streams progress to the UI.
// =============================================================================
import * as marketData from './marketData.js';
import * as research from './research.js';
import * as strategyGen from './strategyGen.js';
import * as indicators from './indicators.js';
import * as sentiment from './sentiment.js';
import * as regime from './regime.js';
import * as ranking from './ranking.js';
import * as execution from './execution.js';
import * as confluence from './confluence.js';

// Ordered registry (agent ids). The core agents plus the KB-driven
// Confluence scorer (07_setups_and_confluence_checklist.md), which runs in the
// strategy stage once internals/macro/session context is available.
export const AGENTS = [
  marketData, research, strategyGen, indicators, sentiment, regime, ranking, execution, confluence,
];

export const AGENT_BY_ID = Object.fromEntries(AGENTS.map((a) => [a.meta.id, a]));

/** Run a single agent by id; returns its result object. */
export function runAgent(id, ctx) {
  const mod = AGENT_BY_ID[id];
  if (!mod) throw new Error(`Unknown agent: ${id}`);
  return mod.run(ctx);
}

// ---------------------------------------------------------------------------
//  Voting & consensus — each agent casts a vote on ONE strategy (the top-ranked by default).
//  Votes are derived deterministically from the agents' own outputs so the
//  "HOW THE AI DECIDED" chain is fully explainable.
// ---------------------------------------------------------------------------
export function buildVotes(ctx, top = ctx.ranking?.[0]) {
  const votes = [];

  const add = (id, name, vote, confidence, reasoning) =>
    votes.push({ agentId: id, name, vote, confidence: +confidence.toFixed(2), reasoning });

  // 1. Market data — trend direction.
  const up = (ctx.agentResults?.market_data?.outputs?.return20Pct ?? 0) > 0;
  add('market_data', 'Market Data', up ? 'approve' : 'hold', up ? 0.7 : 0.5,
    `Price is ${up ? 'higher' : 'flat or lower'} than 20 bars ago.`);

  // 2. Research — a paper can explain an idea, but it says nothing about today.
  add('research', 'Research', 'hold', 0.2, 'Background only. A paper cannot confirm a trade right now.');

  // 3. Strategy gen — approves its own top candidate fit.
  const fit = ctx.candidates?.find((c) => c.id === top?.id)?.regimeFit || 'low';
  add('strategy_gen', 'Strategy Gen', fit === 'high' ? 'approve' : fit === 'medium' ? 'hold' : 'reject',
    fit === 'high' ? 0.75 : fit === 'medium' ? 0.5 : 0.4,
    `This strategy's regime fit is "${fit}".`);

  // 4. Indicators — MACD / RSI alignment.
  const ind = ctx.indicators?.latest;
  const bullish = ind && ind.macd != null && ind.macdSignal != null && ind.macd > ind.macdSignal;
  add('indicators', 'Indicators', bullish ? 'approve' : 'hold', bullish ? 0.65 : 0.5,
    `MACD is ${bullish ? 'above' : 'below'} its signal; RSI(14)=${ind?.rsi14 ?? 'n/a'}.`);

  // 5. Sentiment — only counts when it read real headlines; otherwise abstains.
  const liveHeadlines = (ctx.macro?.headlines || []).some((h) => h.source === 'REAL');
  const sLabel = liveHeadlines ? ctx.sentiment?.label : null;
  add('sentiment', 'Sentiment', sLabel === 'Bullish' ? 'approve' : sLabel === 'Bearish' ? 'reject' : 'hold',
    liveHeadlines ? 0.35 : 0.1, liveHeadlines ? `Headline sentiment is ${sLabel} (low weight).` : 'No live headline feed in this run, so it abstains.');

  // 6. Regime — does regime suit the strategy family?
  const regApprove = fit === 'high';
  add('regime', 'Regime', regApprove ? 'approve' : 'hold', regApprove ? 0.7 : 0.5,
    `Current regime "${ctx.regime?.label}" ${regApprove ? 'suits' : 'is neutral for'} the strategy.`);

  // 7. Ranking — composite strength.
  const strong = (top?.composite ?? 0) > 0.55;
  add('ranking', 'Ranking', strong ? 'approve' : 'hold', strong ? 0.75 : 0.5,
    `Composite score ${top?.composite ?? 'n/a'} (${top?.signal === 'long' ? 'signalling long now' : 'no entry signal now'}).`);

  // 8. Execution — risk engine armed.
  const execOut = ctx.agentResults?.execution?.outputs;
  add('execution', 'Execution', execOut?.riskReady ? 'approve' : 'reject', execOut?.riskReady ? 0.6 : 0.9,
    execOut?.riskReady ? 'Risk engine armed; plan ready.' : 'Risk engine blocked.');

  // 9. Confluence — the KB 7-point checklist is the backbone of "most
  //     confident". Size tier maps directly to a vote: FULL→approve,
  //     HALF→hold, NO-TRADE→reject. Confidence scales with the score.
  const conf = ctx.confluenceById?.[top?.id];
  if (conf) {
    const cVote = conf.tier === 'full' ? 'approve' : conf.tier === 'half' ? 'hold' : 'reject';
    add('confluence', 'Confluence', cVote, 0.5 + (conf.score / 7) * 0.45,
      `7-point checklist: ${conf.score}/7 → ${conf.tierLabel}. `
      + `${conf.checks.filter((c) => c.pass).map((c) => c.label).join(', ') || 'no checks passed'}.`);
  }

  // Consensus: weighted approve share.
  const scoreOf = (v) => (v.vote === 'approve' ? 1 : v.vote === 'hold' ? 0.5 : 0);
  const totalW = votes.reduce((a, v) => a + v.confidence, 0) || 1;
  const weighted = votes.reduce((a, v) => a + scoreOf(v) * v.confidence, 0) / totalW;
  const consensus = {
    score: +(weighted * 100).toFixed(0),
    approve: votes.filter((v) => v.vote === 'approve').length,
    hold: votes.filter((v) => v.vote === 'hold').length,
    reject: votes.filter((v) => v.vote === 'reject').length,
    label: weighted >= 0.66 ? 'Agents lean towards the trade' : weighted >= 0.45 ? 'Agents are split' : 'Agents lean against the trade',
  };

  return { votes, consensus };
}

// ---------------------------------------------------------------------------
//  Strategy cards — the rich objects the UI renders.
// ---------------------------------------------------------------------------
export function buildStrategyCards(ctx) {
  const rankMap = Object.fromEntries((ctx.ranking || []).map((r) => [r.id, r]));
  return (ctx.candidates || [])
    .map((c) => {
      const r = rankMap[c.id] || {};
      const { votes, consensus } = buildVotes(ctx, r); // the vote on this setup
      return {
        id: c.id, name: c.name, family: c.family, params: c.params,
        description: c.description, why: c.why, inspiredBy: c.inspiredBy,
        rank: r.rank, composite: r.composite,
        rankComponents: r.components,       // each part of the score, so it can be checked
        signalSince: c.signalSince,
        signal: c.signal,                   // 'long' | 'flat' on the newest finished bar
        regimeFit: c.regimeFit,
        setupLabel: c.setupLabel, nqSetup: c.nqSetup,
        bestRegime: c.bestRegime, worstRegime: c.worstRegime,
        votes, consensus,
        confluence: c.confluence || null,   // 7-point checklist: score, size tier, checks
      };
    })
    .sort((a, b) => (a.rank || 99) - (b.rank || 99));
}

// ---------------------------------------------------------------------------
//  Research map — nodes (research + strategies + symbol) and edges linking a
//  research paper to the strategies it inspired.
// ---------------------------------------------------------------------------
export function buildResearchMap(ctx) {
  const nodes = [];
  const edges = [];
  const researchTitle = ctx.research?.title || 'Research';
  const researchId = 'research:main';
  nodes.push({ id: researchId, label: researchTitle, type: 'research' });
  nodes.push({ id: `symbol:${ctx.symbol}`, label: ctx.symbol, type: 'symbol' });

  for (const c of ctx.candidates || []) {
    const sid = `strategy:${c.id}`;
    nodes.push({ id: sid, label: c.name, type: 'strategy', family: c.family });
    edges.push({ from: researchId, to: sid, label: 'inspired' });
    edges.push({ from: sid, to: `symbol:${ctx.symbol}`, label: 'trades' });
  }
  return { nodes, edges };
}
