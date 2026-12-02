// =============================================================================
//  Agent 5 — Sentiment (News Headlines)
//  Uses the transparent lexicon scorer over a CURATED, clearly-illustrative
//  demo headline set (see services/sentiment.js). Honest about being demo data.
// =============================================================================
import { analyzeSentiment } from '../services/sentiment.js';

export const meta = { id: 'sentiment', name: 'Sentiment (News)', emoji: '📰' };

export function run(ctx) {
  const s = analyzeSentiment(ctx.data.kind);
  ctx.sentiment = s;
  return {
    ...meta,
    status: 'done',
    inputs: { headlines: s.scored.length, source: s.source },
    outputs: {
      label: s.label,
      composite: s.composite,
      headlines: s.scored.map((h) => ({ headline: h.headline, score: h.score })),
    },
    reasoning: s.reasoning,
  };
}
