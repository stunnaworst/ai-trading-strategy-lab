// =============================================================================
//  Agent 3 — Strategy Generation
//  Produces 3–6 candidate strategies from the library, picking parameters and
//  ordering them by what the detected regime + research suggest. Each candidate
//  carries a plain-English rationale and links back to the research that
//  inspired it (for the Research Map).
// =============================================================================
import { STRATEGIES } from '../services/strategies.js';

export const meta = { id: 'strategy_gen', name: 'Strategy Generation', emoji: '🧪' };

export function run(ctx) {
  const regime = ctx.regime || { trending: true, highVolatility: false };
  const researchTitle = ctx.research?.title || 'none';

  // Choose which families to favor based on regime.
  const favorTrend = regime.trending;
  const all = Object.values(STRATEGIES);

  // Build candidate list (all families represented, then ordered by fit).
  const candidates = all.map((s) => {
    const params = { ...s.defaultParams };
    const regimeFit =
      (favorTrend && s.family === 'Trend') ||
      (!favorTrend && s.family === 'Mean-Reversion')
        ? 'high'
        : s.family === 'Breakout'
          ? 'medium'
          : 'low';
    return {
      id: s.id,
      name: s.name,
      family: s.family,
      params,
      description: s.describe(params),
      why: s.why,
      bestRegime: s.bestRegime,
      worstRegime: s.worstRegime,
      regimeFit,
      inspiredBy: researchTitle, // link for the Research Map
    };
  });

  // Order: regime-fit first, keep 3–6.
  const rank = { high: 0, medium: 1, low: 2 };
  candidates.sort((a, b) => rank[a.regimeFit] - rank[b.regimeFit]);
  const chosen = candidates.slice(0, 6);
  ctx.candidates = chosen;

  const reasoning =
    `Detected regime "${regime.label || (favorTrend ? 'trending' : 'range')}" → favoring ` +
    `${favorTrend ? 'TREND' : 'MEAN-REVERSION'} families. Generated ${chosen.length} candidate strategies ` +
    `across ${new Set(chosen.map((c) => c.family)).size} families, each with starting parameters. ` +
    `These will be backtested, risk-checked, and ranked before any demo deployment.`;

  return {
    ...meta,
    status: 'done',
    inputs: { regime: regime.label, research: researchTitle },
    outputs: { count: chosen.length, candidates: chosen.map((c) => ({ id: c.id, name: c.name, family: c.family, regimeFit: c.regimeFit })) },
    reasoning,
  };
}
