// =============================================================================
//  Agent 8 — Strategy Ranking
//  Ranks backtested strategies by a transparent COMPOSITE score combining
//  Sharpe, drawdown, and robustness. The exact formula is exposed so the
//  ranking logic is auditable (nothing hidden).
// =============================================================================
export const meta = { id: 'ranking', name: 'Strategy Ranking', emoji: '🏆' };

// Weights for the composite score (sum ≈ 1). Editable & documented.
//  - confluence = the KB 7-point checklist (07_setups_and_confluence_checklist.md).
//    It is weighted meaningfully so "most confident" genuinely means highest
//    confluence, not just best backtest. Backtest quality (Sharpe/DD/robustness)
//    still matters so a flukey high-confluence idea with a terrible backtest
//    can't top the list on its own.
const WEIGHTS = { sharpe: 0.30, drawdown: 0.15, robustness: 0.25, confluence: 0.30 };

export function run(ctx) {
  const bts = ctx.backtests || [];
  const confById = ctx.confluenceById || {};

  const scored = bts.map((b) => {
    // Normalize each component to ~0..1.
    const sharpeScore = clamp01((b.metrics.sharpe + 1) / 4);          // Sharpe -1..3 -> 0..1
    const ddScore = clamp01(1 - Math.abs(b.metrics.maxDrawdownPct) / 50); // 0% dd ->1, -50% ->0
    const oos = b.robustness.outOfSampleSharpe;
    const robScore = clamp01((oos + 1) / 3) * (b.overfitWarning ? 0.6 : 1); // penalize overfit
    const confScore = clamp01((confById[b.id]?.score ?? 0) / 7);      // 0..7 checks -> 0..1
    const composite =
      WEIGHTS.sharpe * sharpeScore + WEIGHTS.drawdown * ddScore
      + WEIGHTS.robustness * robScore + WEIGHTS.confluence * confScore;

    // Derive a client-friendly risk level + expected return band.
    const riskLevel = riskFrom(b.metrics.maxDrawdownPct, b.robustness.paramSensitivity);
    return {
      id: b.id,
      name: b.name,
      family: b.family,
      composite: +composite.toFixed(3),
      components: {
        sharpeScore: +sharpeScore.toFixed(2),
        drawdownScore: +ddScore.toFixed(2),
        robustnessScore: +robScore.toFixed(2),
        confluenceScore: +confScore.toFixed(2),
      },
      confluence: confById[b.id]?.score ?? null,
      riskLevel,
    };
  });

  scored.sort((a, b) => b.composite - a.composite);
  scored.forEach((s, i) => (s.rank = i + 1));
  ctx.ranking = scored;

  const top = scored[0];
  const reasoning =
    `Ranked ${scored.length} strategies by composite = ` +
    `${WEIGHTS.sharpe}·Sharpe + ${WEIGHTS.drawdown}·Drawdown + ${WEIGHTS.robustness}·Robustness ` +
    `+ ${WEIGHTS.confluence}·Confluence (KB 7-point checklist) ` +
    `(overfit-flagged strategies have robustness down-weighted 40%). ` +
    `Top pick: ${top ? `${top.name} (score ${top.composite}, ${top.riskLevel} risk, ` +
    `confluence ${top.confluence ?? 'n/a'}/7)` : 'n/a'}.`;

  return {
    ...meta,
    status: 'done',
    inputs: { weights: WEIGHTS, candidates: scored.length },
    outputs: scored.map((s) => ({ rank: s.rank, name: s.name, composite: s.composite, riskLevel: s.riskLevel })),
    reasoning,
  };
}

function clamp01(x) { return Math.max(0, Math.min(1, x)); }

function riskFrom(maxDDPct, sensitivity) {
  const dd = Math.abs(maxDDPct);
  if (dd > 30 || sensitivity > 1.2) return 'High';
  if (dd > 15 || sensitivity > 0.7) return 'Medium';
  return 'Low';
}
