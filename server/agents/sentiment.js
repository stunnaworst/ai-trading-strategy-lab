// =============================================================================
//  Agent 5 — Sentiment (News Headlines), NASDAQ-focused.
//
//  When the pipeline has gathered macro context (ctx.macro from macro.js), this
//  agent reads REAL mega-cap headlines + cross-asset moves and produces a
//  per-name + aggregate NASDAQ read, flagging names likely to move NQ. Every
//  item is labelled REAL or ILLUSTRATIVE. If no macro context is present it
//  falls back to the transparent, clearly-illustrative demo scorer.
// =============================================================================
import { analyzeSentiment, analyzeNasdaqSentiment } from '../services/sentiment.js';

export const meta = { id: 'sentiment', name: 'Sentiment (News)', emoji: '📰' };

export function run(ctx) {
  const hasMacro = ctx.macro && Array.isArray(ctx.macro.headlines) && ctx.macro.headlines.length;
  const s = hasMacro
    ? analyzeNasdaqSentiment(ctx.macro, ctx.symbol)
    : analyzeSentiment(ctx.data?.kind);
  ctx.sentiment = s;

  // Build an honest, inspectable outputs block for the agent card.
  const outputs = {
    label: s.label,
    composite: s.composite,
    source: s.source,
    headlines: (s.scored || []).map((h) => ({ headline: h.headline, score: h.score })),
  };
  if (hasMacro) {
    outputs.aggregate = s.aggregate;                    // risk tilt + avg mega-cap move
    outputs.flaggedNqMovers = s.flaggedNqMovers;        // names likely to move NQ
    outputs.perName = s.perName.map((p) => ({
      symbol: p.symbol, source: p.source, changePct: p.changePct,
      headlineScore: p.headlineScore, likelyMovesNq: p.likelyMovesNq,
    }));
    outputs.crossAsset = s.crossAsset.map((c) => ({
      label: c.label, changePct: c.changePct, source: c.source,
    }));
    outputs.nextHighImpact = s.calendar?.nextHighImpact || null;
  }

  return {
    ...meta,
    status: 'done',
    inputs: {
      headlines: (s.scored || []).length,
      source: s.source,
      realHeadlines: hasMacro ? s.aggregate.realHeadlineCount : 0,
    },
    outputs,
    reasoning: s.reasoning,
  };
}
