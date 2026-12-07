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
      // C7 — NASDAQ/NQ setup framing (KB 07). setupLabel drives the trend-vs-range
      // pill on the card; nqSetup names the documented intraday setup it proxies.
      setupLabel: s.setupLabel || (s.family === 'Mean-Reversion' ? 'range' : s.family === 'Breakout' ? 'breakout' : 'trend'),
      nqSetup: s.nqSetup || null,
      inspiredBy: researchTitle, // link for the Research Map
    };
  });

  // Order: regime-fit first, keep 3–6.
  const rank = { high: 0, medium: 1, low: 2 };
  candidates.sort((a, b) => rank[a.regimeFit] - rank[b.regimeFit]);
  const chosen = candidates.slice(0, 6);
  ctx.candidates = chosen;

  // Which NASDAQ/NQ setups are in play this run (for the agent card + stream).
  const setupMix = [...new Set(chosen.map((c) => c.setupLabel))].join(' + ');
  const reasoning =
    `Detected regime "${regime.label || (favorTrend ? 'trending' : 'range')}" → favoring ` +
    `${favorTrend ? 'TREND (ORB / 9-20 EMA pullback / momentum continuation)' : 'RANGE (VWAP/POC mean-reversion, failed-breakout fade)'} ` +
    `NASDAQ setups (KB 07). Generated ${chosen.length} candidates across ` +
    `${new Set(chosen.map((c) => c.family)).size} families (${setupMix}), each a daily/hourly proxy for the ` +
    `listed intraday setup. They are backtested, confluence-scored (7-point checklist), risk-checked, and ` +
    `ranked by confidence before any demo deployment.`;

  return {
    ...meta,
    status: 'done',
    inputs: { regime: regime.label, research: researchTitle },
    outputs: { count: chosen.length, candidates: chosen.map((c) => ({ id: c.id, name: c.name, family: c.family, regimeFit: c.regimeFit })) },
    reasoning,
  };
}
