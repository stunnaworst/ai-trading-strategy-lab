// =============================================================================
//  Agent 7 — Backtesting & Robustness
//  For each candidate, runs a real vectorized backtest (fees + slippage) over
//  the full series, plus: in-sample/out-of-sample split, walk-forward, and a
//  parameter-sensitivity sweep. Attaches equity curve, trades, metrics, and an
//  overfitting warning where relevant.
// =============================================================================
import {
  backtestStrategy, inSampleOutOfSample, walkForward, parameterSensitivity,
} from '../services/backtest.js';

export const meta = { id: 'backtest', name: 'Backtesting & Robustness', emoji: '⚙️' };

export function run(ctx) {
  const { bars } = ctx;
  const candidates = ctx.candidates || [];
  const results = [];

  for (const c of candidates) {
    const bt = backtestStrategy(c.id, bars, c.params);
    const iso = inSampleOutOfSample(c.id, bars, c.params);
    const wf = walkForward(c.id, bars, c.params);
    const sens = parameterSensitivity(c.id, bars);

    // Overfitting heuristic: big IS→OOS degradation OR high param sensitivity.
    const overfitRisk =
      iso.degradation > 0.5 || sens.sensitivity > 1.0 || wf.positiveFolds < Math.ceil(wf.totalFolds / 2);
    const overfitWarning = overfitRisk
      ? buildWarning(iso, sens, wf)
      : null;

    results.push({
      id: c.id,
      name: c.name,
      family: c.family,
      params: c.params,
      metrics: bt.metrics,
      equityCurve: downsample(bt.equityCurve, 180),
      trades: bt.trades.slice(-25), // last 25 trades for the UI
      tradeCount: bt.trades.length,
      robustness: {
        inSampleSharpe: iso.inSample.sharpe,
        outOfSampleSharpe: iso.outOfSample.sharpe,
        degradation: iso.degradation,
        walkForwardAvgSharpe: wf.avgSharpe,
        walkForwardPositiveFolds: `${wf.positiveFolds}/${wf.totalFolds}`,
        paramSensitivity: sens.sensitivity,
      },
      overfitWarning,
    });
  }

  ctx.backtests = results;

  const best = [...results].sort((a, b) => b.metrics.sharpe - a.metrics.sharpe)[0];
  const reasoning =
    `Backtested ${results.length} strategies with 5bps fees + 5bps slippage per side, ` +
    `then stress-tested each with an out-of-sample split, ${results[0]?.robustness ? '' : ''}walk-forward folds, ` +
    `and a parameter sweep. Best in-sample Sharpe: ${best ? `${best.name} (${best.metrics.sharpe})` : 'n/a'}. ` +
    `${results.filter((r) => r.overfitWarning).length} strategy(ies) flagged for overfitting risk.`;

  return {
    ...meta,
    status: 'done',
    inputs: { candidates: candidates.length, fees: '5bps', slippage: '5bps' },
    outputs: results.map((r) => ({
      id: r.id, name: r.name, sharpe: r.metrics.sharpe,
      totalReturnPct: r.metrics.totalReturnPct, maxDrawdownPct: r.metrics.maxDrawdownPct,
      overfit: Boolean(r.overfitWarning),
    })),
    reasoning,
  };
}

function buildWarning(iso, sens, wf) {
  const reasons = [];
  if (iso.degradation > 0.5)
    reasons.push(`out-of-sample Sharpe (${iso.outOfSample.sharpe}) is well below in-sample (${iso.inSample.sharpe})`);
  if (sens.sensitivity > 1.0)
    reasons.push(`results are highly sensitive to parameters (CoV ${sens.sensitivity})`);
  if (wf.positiveFolds < Math.ceil(wf.totalFolds / 2))
    reasons.push(`only ${wf.positiveFolds}/${wf.totalFolds} walk-forward folds were profitable`);
  return `⚠ Overfitting risk: ${reasons.join('; ')}. Treat backtest metrics with caution.`;
}

/** Reduce an array to ~maxPoints for charting without distorting the shape. */
function downsample(arr, maxPoints) {
  if (arr.length <= maxPoints) return arr.map((v) => +v.toFixed(4));
  const step = arr.length / maxPoints;
  const out = [];
  for (let i = 0; i < maxPoints; i++) out.push(+arr[Math.floor(i * step)].toFixed(4));
  out.push(+arr[arr.length - 1].toFixed(4));
  return out;
}
