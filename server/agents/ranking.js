// =============================================================================
//  Agent — Strategy Ranking
//  Orders the candidates by how well they fit the market RIGHT NOW. The formula
//  is shown in the UI. It is not a forecast and uses no past-performance numbers.
//
//    score = 0.6 x confluence (checks passed / 7)
//          + 0.2 x regime fit (high 1, medium 0.5, low 0)
//          + 0.2 x entry signal active now
// =============================================================================
export const meta = { id: 'ranking', name: 'Strategy Ranking', emoji: '🏆' };

const WEIGHTS = { confluence: 0.6, regimeFit: 0.2, signal: 0.2 };
const FIT = { high: 1, medium: 0.5, low: 0 };

export function run(ctx) {
  const scored = (ctx.candidates || []).map((c) => {
    const parts = {
      confluence: +((c.confluence?.score ?? 0) / 7).toFixed(2),
      regimeFit: FIT[c.regimeFit] ?? 0,
      signal: c.signal === 'long' ? 1 : 0,
    };
    const composite = Object.entries(WEIGHTS).reduce((sum, [k, w]) => sum + w * parts[k], 0);
    return {
      id: c.id, name: c.name, family: c.family, signal: c.signal,
      composite: +composite.toFixed(3), components: parts, confluence: c.confluence?.score ?? null,
    };
  });
  scored.sort((a, b) => b.composite - a.composite);
  scored.forEach((s, i) => { s.rank = i + 1; });
  ctx.ranking = scored;

  const top = scored[0];
  return {
    ...meta,
    status: 'done',
    inputs: { weights: WEIGHTS, candidates: scored.length },
    outputs: scored.map((s) => ({ rank: s.rank, name: s.name, composite: s.composite, signal: s.signal })),
    reasoning: 'Score = 0.6 × confluence + 0.2 × regime fit + 0.2 × entry signal active now. '
      + (top ? `Top: ${top.name} (${top.composite}, confluence ${top.confluence}/7, ${top.signal === 'long' ? 'signalling long' : 'no entry signal'}).` : 'No candidates.'),
  };
}
