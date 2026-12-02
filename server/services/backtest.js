// =============================================================================
//  backtest.js — Vectorized long/flat backtester with fees & slippage, plus
//  robustness tooling: walk-forward, in-sample/out-of-sample split, and a
//  parameter-sensitivity sweep.
//
//  Conventions / honesty:
//   - Signals are SHIFTED one bar forward (trade on next bar's open-ish close)
//     to avoid look-ahead bias.
//   - Fees + slippage are charged on every position change (round-turn aware).
//   - Metrics (Sharpe, drawdown, win rate, profit factor) are computed from the
//     realized equity curve. These are BACKTESTS, not guaranteed returns.
// =============================================================================
import { STRATEGIES } from './strategies.js';
import { simpleReturns } from './indicators.js';

const FEE = 0.0005;        // 5 bps per side (commission-ish)
const SLIPPAGE = 0.0005;   // 5 bps per side
const BARS_PER_YEAR = 252; // daily annualization

/**
 * Core engine. Given bars + a position array (1/0), compute the equity curve,
 * per-bar strategy returns, trade list, and summary metrics.
 */
export function runBacktest(bars, positions, opts = {}) {
  const fee = opts.fee ?? FEE;
  const slip = opts.slippage ?? SLIPPAGE;
  const closes = bars.map((b) => b.close);
  const mktRet = simpleReturns(closes);

  // Shift positions forward by 1 bar (decide today, hold from next bar).
  const pos = positions.map((_, i) => (i === 0 ? 0 : positions[i - 1]));

  const stratRet = new Array(bars.length).fill(0);
  const trades = [];
  let equity = 1;
  const equityCurve = new Array(bars.length).fill(1);
  let openTrade = null;

  for (let i = 1; i < bars.length; i++) {
    const changed = pos[i] !== pos[i - 1];
    let cost = 0;
    if (changed) cost = fee + slip; // charged on entry and on exit
    let r = pos[i] * mktRet[i] - cost;
    stratRet[i] = r;
    equity *= 1 + r;
    equityCurve[i] = equity;

    // Trade bookkeeping (entry when 0->1, exit when 1->0).
    if (pos[i] === 1 && pos[i - 1] === 0) {
      openTrade = { entryIdx: i, entryTime: bars[i].t, entryPrice: closes[i], retAccum: 0 };
    }
    if (openTrade) openTrade.retAccum = equity; // track for pnl calc below
    if (pos[i] === 0 && pos[i - 1] === 1 && openTrade) {
      const exitPrice = closes[i];
      const grossRet = exitPrice / openTrade.entryPrice - 1;
      const netRet = grossRet - 2 * (fee + slip);
      trades.push({
        entryTime: openTrade.entryTime,
        exitTime: bars[i].t,
        entryPrice: +openTrade.entryPrice.toFixed(4),
        exitPrice: +exitPrice.toFixed(4),
        bars: i - openTrade.entryIdx,
        returnPct: +(netRet * 100).toFixed(3),
        win: netRet > 0,
      });
      openTrade = null;
    }
  }

  const metrics = computeMetrics(stratRet, equityCurve, trades, mktRet);
  return { equityCurve, stratRet, trades, metrics };
}

/** Summary performance metrics from the realized returns & trades. */
export function computeMetrics(stratRet, equityCurve, trades, mktRet) {
  const n = stratRet.length;
  const active = stratRet.slice(1);
  const mean = active.reduce((a, b) => a + b, 0) / (active.length || 1);
  const variance = active.reduce((a, b) => a + (b - mean) ** 2, 0) / (active.length || 1);
  const sd = Math.sqrt(variance);
  const sharpe = sd === 0 ? 0 : (mean / sd) * Math.sqrt(BARS_PER_YEAR);

  // Max drawdown from equity curve.
  let peak = equityCurve[0], maxDD = 0;
  for (const e of equityCurve) {
    if (e > peak) peak = e;
    const dd = (e - peak) / peak;
    if (dd < maxDD) maxDD = dd;
  }

  const totalReturn = equityCurve[n - 1] / equityCurve[0] - 1;
  const years = n / BARS_PER_YEAR;
  const cagr = years > 0 ? Math.pow(equityCurve[n - 1] / equityCurve[0], 1 / years) - 1 : 0;

  const wins = trades.filter((t) => t.win);
  const losses = trades.filter((t) => !t.win);
  const winRate = trades.length ? wins.length / trades.length : 0;
  const grossWin = wins.reduce((a, t) => a + t.returnPct, 0);
  const grossLoss = Math.abs(losses.reduce((a, t) => a + t.returnPct, 0));
  const profitFactor = grossLoss === 0 ? (grossWin > 0 ? 99 : 0) : grossWin / grossLoss;

  return {
    totalReturnPct: +(totalReturn * 100).toFixed(2),
    cagrPct: +(cagr * 100).toFixed(2),
    sharpe: +sharpe.toFixed(2),
    maxDrawdownPct: +(maxDD * 100).toFixed(2),
    winRatePct: +(winRate * 100).toFixed(1),
    profitFactor: +profitFactor.toFixed(2),
    trades: trades.length,
    exposurePct: +((stratRet.filter((r) => r !== 0).length / (n || 1)) * 100).toFixed(1),
  };
}

/** Build signals for a strategy id + params. */
export function signalsFor(stratId, bars, params) {
  const strat = STRATEGIES[stratId];
  const p = { ...strat.defaultParams, ...(params || {}) };
  return strat.signals(bars, p);
}

/** Full backtest for a strategy over the whole series. */
export function backtestStrategy(stratId, bars, params) {
  const positions = signalsFor(stratId, bars, params);
  return runBacktest(bars, positions);
}

/**
 * In-sample / out-of-sample split (default 70/30). Returns metrics for each and
 * a degradation ratio used to flag overfitting.
 */
export function inSampleOutOfSample(stratId, bars, params, splitPct = 0.7) {
  const cut = Math.floor(bars.length * splitPct);
  const isBars = bars.slice(0, cut);
  const oosBars = bars.slice(cut);
  const is = backtestStrategy(stratId, isBars, params);
  const oos = backtestStrategy(stratId, oosBars, params);
  const degradation =
    is.metrics.sharpe !== 0 ? +(1 - oos.metrics.sharpe / is.metrics.sharpe).toFixed(2) : 0;
  return { inSample: is.metrics, outOfSample: oos.metrics, degradation };
}

/**
 * Walk-forward: roll a train/test window across the series and average the
 * out-of-sample Sharpe. A robust strategy stays positive across folds.
 */
export function walkForward(stratId, bars, params, folds = 4) {
  const foldSize = Math.floor(bars.length / (folds + 1));
  const results = [];
  for (let k = 1; k <= folds; k++) {
    const testStart = foldSize * k;
    const testEnd = Math.min(testStart + foldSize, bars.length);
    const testBars = bars.slice(testStart, testEnd);
    if (testBars.length < 30) continue;
    const bt = backtestStrategy(stratId, testBars, params);
    results.push({ fold: k, sharpe: bt.metrics.sharpe, returnPct: bt.metrics.totalReturnPct });
  }
  const avgSharpe = results.length
    ? +(results.reduce((a, r) => a + r.sharpe, 0) / results.length).toFixed(2)
    : 0;
  const positiveFolds = results.filter((r) => r.sharpe > 0).length;
  return { folds: results, avgSharpe, positiveFolds, totalFolds: results.length };
}

/**
 * Parameter sensitivity sweep over the strategy's paramGrid. Returns the spread
 * of Sharpe across the grid — a wide spread => fragile/overfit-prone.
 */
export function parameterSensitivity(stratId, bars) {
  const strat = STRATEGIES[stratId];
  const grid = strat.paramGrid || {};
  const keys = Object.keys(grid);
  const combos = cartesian(keys.map((k) => grid[k].map((v) => [k, v])));
  const sharpes = [];
  for (const combo of combos) {
    const params = Object.fromEntries(combo);
    const bt = backtestStrategy(stratId, bars, { ...strat.defaultParams, ...params });
    sharpes.push(bt.metrics.sharpe);
  }
  if (!sharpes.length) return { samples: 0, meanSharpe: 0, stdSharpe: 0, sensitivity: 0 };
  const mean = sharpes.reduce((a, b) => a + b, 0) / sharpes.length;
  const std = Math.sqrt(sharpes.reduce((a, b) => a + (b - mean) ** 2, 0) / sharpes.length);
  // Sensitivity = coefficient of variation (how much Sharpe wobbles vs its mean).
  const sensitivity = mean !== 0 ? +Math.abs(std / mean).toFixed(2) : +std.toFixed(2);
  return {
    samples: sharpes.length,
    meanSharpe: +mean.toFixed(2),
    stdSharpe: +std.toFixed(2),
    sensitivity,
  };
}

/** Cartesian product helper for the param grid. */
function cartesian(arrays) {
  return arrays.reduce((acc, cur) => {
    const out = [];
    for (const a of acc) for (const c of cur) out.push([...a, c]);
    return out;
  }, [[]]);
}
