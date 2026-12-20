// =============================================================================
//  sentiment.js — Lightweight, transparent headline sentiment, NASDAQ-focused.
//
//  HONESTY: the scorer is a simple, explainable lexicon model — no black box.
//  Phase 1 now prefers REAL mega-cap headlines + cross-asset moves from macro.js
//  (ingestion-layer sources) and labels each item REAL or ILLUSTRATIVE. When no
//  macro context is available it falls back to a CURATED DEMO headline set.
//
//  Two entry points:
//    - analyzeNasdaqSentiment(macro, focus) → per-mega-cap + aggregate NASDAQ
//      read, used when the pipeline has fetched macro context.
//    - analyzeSentiment(kind) → the offline, clearly-illustrative fallback.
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
  // NOTE: crypto removed — Phase 1 universe is NASDAQ-only.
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

/**
 * NASDAQ-focused sentiment from the macro context (macro.js): scores REAL
 * mega-cap headlines with the lexicon, merges each name's % move, flags the
 * names big enough to likely move NQ, and blends a cross-asset risk tilt into a
 * single aggregate NASDAQ read. Every item is labelled REAL or ILLUSTRATIVE.
 *
 * @param {object} macro  the object returned by getMacroContext()
 * @param {string} [focus] the symbol the pipeline is analyzing (highlighted)
 */
export function analyzeNasdaqSentiment(macro, focus = null) {
  const headlines = macro?.headlines || [];
  const capMoves = Object.fromEntries((macro?.megaCaps || []).map((m) => [m.symbol, m]));

  // Per-name: headline score + the name's move + REAL/ILLUSTRATIVE provenance.
  const perName = headlines.map((h) => {
    const { score, hits } = scoreHeadline(h.title || '');
    const cap = capMoves[h.symbol] || {};
    return {
      symbol: h.symbol,
      title: h.title,
      publisher: h.publisher,
      source: h.source,                 // 'REAL' | 'ILLUSTRATIVE'
      headlineScore: +score.toFixed(2),
      hits,
      changePct: cap.changePct ?? null,
      likelyMovesNq: !!cap.likelyMovesNq,
      isFocus: focus ? h.symbol === focus : false,
    };
  });

  // Aggregate: average the headline scores, nudged by the macro risk tilt so the
  // read reflects both the words AND the tape.
  const scores = perName.map((p) => p.headlineScore);
  const rawHeadline = scores.length ? scores.reduce((a, b) => a + b, 0) / scores.length : 0;
  const tiltNudge = macro?.riskTilt === 'risk-on' ? 0.5 : macro?.riskTilt === 'risk-off' ? -0.5 : 0;
  const composite = Math.max(-1, Math.min(1, (rawHeadline + tiltNudge) / 2.5));
  let label = 'Neutral';
  if (composite > 0.25) label = 'Bullish';
  else if (composite < -0.25) label = 'Bearish';

  const realCount = perName.filter((p) => p.source === 'REAL').length;
  const flagged = perName.filter((p) => p.likelyMovesNq);
  const scored = perName.map((p) => ({ headline: `[${p.symbol}] ${p.title}`, score: p.headlineScore }));

  const reasoning =
    `NASDAQ mega-cap read across ${perName.length} names `
    + `(${realCount} REAL headlines, ${perName.length - realCount} ILLUSTRATIVE). `
    + `Aggregate ${composite >= 0 ? '+' : ''}${composite.toFixed(2)} → ${label}, `
    + `blending headline tone with a ${String(macro?.riskTilt || 'neutral').toUpperCase()} cross-asset tilt `
    + `(avg mega-cap move ${macro?.avgMegaCapMovePct >= 0 ? '+' : ''}${macro?.avgMegaCapMovePct ?? 0}%). `
    + (flagged.length
      ? `Headlines/moves likely to move NQ: ${flagged.map((f) => f.symbol).join(', ')}. `
      : 'No single mega-cap flagged as an NQ-mover. ')
    + (macro?.calendar?.nextHighImpact
      ? `Next high-impact window: ${macro.calendar.nextHighImpact.label} in ~${macro.calendar.nextHighImpact.minutesAway} min.`
      : 'No further high-impact windows today (built-in recurring calendar).');

  return {
    source: realCount > 0 ? 'mega-cap-macro (REAL + illustrative)' : 'mega-cap-macro (illustrative)',
    label,
    composite: +composite.toFixed(2),
    scored,
    perName,
    aggregate: {
      riskTilt: macro?.riskTilt || 'neutral',
      avgMegaCapMovePct: macro?.avgMegaCapMovePct ?? null,
      realHeadlineCount: realCount,
    },
    flaggedNqMovers: flagged.map((f) => f.symbol),
    crossAsset: macro?.crossAsset || [],
    calendar: macro?.calendar || null,
    reasoning,
  };
}
