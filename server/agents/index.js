// =============================================================================
//  agents/index.js — Agent registry + orchestration helpers.
//
//  Exposes:
//   - AGENTS: the ordered list of the 9 agent modules.
//   - runAgent(id, ctx): run one agent, returning its structured result.
//   - buildVotes(ctx): derive each agent's vote on the top strategy + consensus.
//   - buildStrategyCards(ctx): merge candidate + backtest + ranking into cards.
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
import * as backtest from './backtest.js';
import * as ranking from './ranking.js';
import * as execution from './execution.js';
import * as confluence from './confluence.js';

// Ordered registry (agent ids). The 9 core agents plus the KB-driven
// Confluence scorer (07_setups_and_confluence_checklist.md), which runs in the
// strategy stage once internals/macro/session context is available.
export const AGENTS = [
  marketData, research, strategyGen, indicators, sentiment, regime, backtest, ranking, execution, confluence,
];

export const AGENT_BY_ID = Object.fromEntries(AGENTS.map((a) => [a.meta.id, a]));

/** Run a single agent by id; returns its result object. */
export function runAgent(id, ctx) {
  const mod = AGENT_BY_ID[id];
  if (!mod) throw new Error(`Unknown agent: ${id}`);
  return mod.run(ctx);
}

// ---------------------------------------------------------------------------
//  Voting & consensus — each agent casts a vote on the TOP-RANKED strategy.
//  Votes are derived deterministically from the agents' own outputs so the
//  "HOW THE AI DECIDED" chain is fully explainable.
// ---------------------------------------------------------------------------
export function buildVotes(ctx) {
  const top = ctx.ranking?.[0];
  const bt = ctx.backtests?.find((b) => b.id === top?.id);
  const votes = [];

  const add = (id, name, vote, confidence, reasoning) =>
    votes.push({ agentId: id, name, vote, confidence: +confidence.toFixed(2), reasoning });

  // 1. Market data — trend direction.
  const up = (ctx.agentResults?.market_data?.outputs?.periodReturnPct ?? 0) > 0;
  add('market_data', 'Market Data', up ? 'approve' : 'hold', up ? 0.7 : 0.5,
    `Overall ${up ? 'positive' : 'negative/flat'} price trend over the sample.`);

  // 2. Research — supportive by default (hypothesis present).
  add('research', 'Research', 'approve', 0.55,
    `Research hypothesis provides a rationale consistent with the chosen family.`);

  // 3. Strategy gen — approves its own top candidate fit.
  const fit = ctx.candidates?.find((c) => c.id === top?.id)?.regimeFit || 'low';
  add('strategy_gen', 'Strategy Gen', fit === 'high' ? 'approve' : fit === 'medium' ? 'hold' : 'reject',
    fit === 'high' ? 0.75 : fit === 'medium' ? 0.5 : 0.4,
    `Top strategy's regime fit is "${fit}".`);

  // 4. Indicators — MACD / RSI alignment.
  const ind = ctx.indicators?.latest;
  const bullish = ind && ind.macd != null && ind.macdSignal != null && ind.macd > ind.macdSignal;
  add('indicators', 'Indicators', bullish ? 'approve' : 'hold', bullish ? 0.65 : 0.5,
    `MACD is ${bullish ? 'above' : 'below'} its signal; RSI(14)=${ind?.rsi14 ?? 'n/a'}.`);

  // 5. Sentiment — demo sentiment (lightly weighted).
  const sLabel = ctx.sentiment?.label || 'Neutral';
  add('sentiment', 'Sentiment', sLabel === 'Bullish' ? 'approve' : sLabel === 'Bearish' ? 'reject' : 'hold',
    0.35, `Illustrative demo sentiment is ${sLabel} (low weight).`);

  // 6. Regime — does regime suit the strategy family?
  const regApprove = fit === 'high';
  add('regime', 'Regime', regApprove ? 'approve' : 'hold', regApprove ? 0.7 : 0.5,
    `Current regime "${ctx.regime?.label}" ${regApprove ? 'suits' : 'is neutral for'} the strategy.`);

  // 7. Backtest — Sharpe & overfit.
  const sharpeOk = bt && bt.metrics.sharpe > 0.5 && !bt.overfitWarning;
  add('backtest', 'Backtest', sharpeOk ? 'approve' : bt?.overfitWarning ? 'reject' : 'hold',
    sharpeOk ? 0.8 : 0.5,
    `Sharpe ${bt?.metrics.sharpe ?? 'n/a'}${bt?.overfitWarning ? '; overfit flagged' : ''}.`);

  // 8. Ranking — composite strength.
  const strong = (top?.composite ?? 0) > 0.55;
  add('ranking', 'Ranking', strong ? 'approve' : 'hold', strong ? 0.75 : 0.5,
    `Composite score ${top?.composite ?? 'n/a'} (${top?.riskLevel ?? '?'} risk).`);

  // 9. Execution — risk engine armed.
  const execOut = ctx.agentResults?.execution?.outputs;
  add('execution', 'Execution', execOut?.riskReady ? 'approve' : 'reject', execOut?.riskReady ? 0.6 : 0.9,
    execOut?.riskReady ? 'Risk engine armed; plan ready (awaits approval).' : 'Risk engine blocked.');

  // 10. Confluence — the KB 7-point checklist is the backbone of "most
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
    label: weighted >= 0.66 ? 'Consensus: Deploy' : weighted >= 0.45 ? 'Mixed / Caution' : 'Consensus: Avoid',
  };

  return { votes, consensus };
}

// ---------------------------------------------------------------------------
//  Strategy cards — the rich objects the UI renders.
// ---------------------------------------------------------------------------
export function buildStrategyCards(ctx) {
  const bts = ctx.backtests || [];
  const rankMap = Object.fromEntries((ctx.ranking || []).map((r) => [r.id, r]));
  const candMap = Object.fromEntries((ctx.candidates || []).map((c) => [c.id, c]));

  return bts
    .map((b) => {
      const r = rankMap[b.id] || {};
      const c = candMap[b.id] || {};
      return {
        id: b.id,
        name: b.name,
        family: b.family,
        params: b.params,
        description: c.description,
        why: c.why,
        inspiredBy: c.inspiredBy,
        rank: r.rank,
        composite: r.composite,
        rankComponents: r.components,       // incl. confluenceScore (auditable)
        riskLevel: r.riskLevel,
        setupLabel: c.setupLabel,           // trend-vs-range label (C7)
        nqSetup: c.nqSetup,                 // documented NASDAQ/NQ setup it proxies (C7)
        bestRegime: c.bestRegime,
        worstRegime: c.worstRegime,
        // CONFLUENCE — KB 7-point checklist: score, size tier, per-check breakdown.
        confluence: c.confluence
          ? {
              score: c.confluence.score,
              max: c.confluence.max,
              tier: c.confluence.tier,
              tierLabel: c.confluence.tierLabel,
              checks: c.confluence.checks,
              reasoning: c.confluence.reasoning,
            }
          : null,
        // BACKTESTED metrics (clearly separated from LIVE/DEMO in the UI).
        backtest: {
          expectedReturnPct: b.metrics.cagrPct,     // annualized (illustrative)
          totalReturnPct: b.metrics.totalReturnPct,
          maxDrawdownPct: b.metrics.maxDrawdownPct,
          sharpe: b.metrics.sharpe,
          winRatePct: b.metrics.winRatePct,
          profitFactor: b.metrics.profitFactor,
          trades: b.tradeCount,
          exposurePct: b.metrics.exposurePct,
        },
        robustness: b.robustness,
        overfitWarning: b.overfitWarning,
        equityCurve: b.equityCurve,
        trades: b.trades,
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
