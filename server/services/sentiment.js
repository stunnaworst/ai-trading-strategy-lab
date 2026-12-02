// =============================================================================
//  sentiment.js — Lightweight, transparent headline sentiment.
//
//  HONESTY: Phase 1 ships with a CURATED DEMO headline set (clearly labelled
//  'illustrative') so the app works offline with no keys. The scorer is a
//  simple, explainable lexicon model — no black box. Swapping in a real news
//  feed later only means replacing getHeadlines().
// =============================================================================

// Small polarity lexicon (word -> score). Readable & editable on purpose.
const LEX = {
  surge: 2, soar: 2, rally: 2, beat: 1.5, record: 1.5, upgrade: 1.5, bullish: 2,
  gains: 1, jumps: 1.5, strong: 1, growth: 1, profit: 1, optimistic: 1.5, rebound: 1.5,
  plunge: -2, slump: -2, crash: -2.5, miss: -1.5, downgrade: -1.5, bearish: -2,
  falls: -1, drop: -1.5, weak: -1, loss: -1, fear: -1.5, selloff: -2, warning: -1.5,
  probe: -1, lawsuit: -1.5, cut: -1, concerns: -1,
};

/**
 * Curated, clearly-illustrative demo headlines per symbol family. These are NOT
 * live news — they exist so the sentiment agent has something real to reason
 * over in Phase 1.
 */
const DEMO_HEADLINES = {
  equity: [
    'Shares surge as quarterly results beat expectations',
    'Analysts upgrade stock citing strong growth outlook',
    'Regulatory probe raises investor concerns over near-term guidance',
    'Company announces record revenue but warns on margins',
  ],
  etf: [
    'Broad market rally lifts index to fresh highs',
    'Investors optimistic as inflation data cools',
    'Volatility jumps amid rate-cut uncertainty',
  ],
  crypto: [
    'Crypto rallies as institutional inflows surge',
    'Bitcoin rebound gains steam after key support holds',
    'Selloff fears ease but regulatory warning weighs on sentiment',
    'Exchange outage sparks brief plunge before recovery',
  ],
  unknown: ['Markets mixed as traders weigh economic data'],
};

/** Return illustrative demo headlines for a symbol kind. */
export function getHeadlines(kind) {
  return DEMO_HEADLINES[kind] || DEMO_HEADLINES.unknown;
}

/** Score one headline with the lexicon; return {score, hits}. */
function scoreHeadline(text) {
  const words = text.toLowerCase().replace(/[^a-z\s]/g, '').split(/\s+/);
  let score = 0;
  const hits = [];
  for (const w of words) {
    if (LEX[w] != null) { score += LEX[w]; hits.push({ word: w, weight: LEX[w] }); }
  }
  return { score, hits };
}

/**
 * Produce an overall sentiment analysis object: per-headline scores, a
 * normalized composite (-1..1), a label, and plain-English reasoning.
 */
export function analyzeSentiment(kind) {
  const headlines = getHeadlines(kind);
  const scored = headlines.map((h) => ({ headline: h, ...scoreHeadline(h) }));
  const raw = scored.reduce((a, s) => a + s.score, 0);
  // Normalize by headline count & a soft cap to keep it in -1..1.
  const composite = Math.max(-1, Math.min(1, raw / (scored.length * 2.5)));
  let label = 'Neutral';
  if (composite > 0.25) label = 'Bullish';
  else if (composite < -0.25) label = 'Bearish';

  const pos = scored.filter((s) => s.score > 0).length;
  const neg = scored.filter((s) => s.score < 0).length;
  const reasoning =
    `Scored ${scored.length} illustrative headlines with a transparent lexicon: ` +
    `${pos} net-positive, ${neg} net-negative. Composite ${composite.toFixed(2)} → ${label}. ` +
    `This is a demo signal (not live news) and is weighted lightly in the consensus.`;

  return { source: 'illustrative-demo', label, composite: +composite.toFixed(2), scored, reasoning };
}
