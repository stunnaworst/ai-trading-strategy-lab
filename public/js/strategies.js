// =============================================================================
//  strategies.js (frontend) — Renders ranked strategy cards. Each card clearly
//  separates BACKTESTED (hypothetical) metrics from DEMO/live, shows risk level,
//  best/worst regimes, a plain-English "why", and an overfitting warning.
// =============================================================================
import { $, el, fmtPct, fmtNum } from './api.js';

/**
 * @param {Array} strategies
 * @param {function} onDeploy  called with strategyId when "Deploy" is clicked
 */
export function renderStrategies(strategies, onDeploy) {
  const root = $('#strategies');
  root.innerHTML = '';
  for (const s of strategies) {
    const bt = s.backtest;
    root.append(
      el('article', { class: `strategy-card ${s.rank === 1 ? 'rank-1' : ''}`, 'aria-label': `Strategy: ${s.name}` }, [
        el('div', { class: 'strat-head' }, [
          el('div', {}, [
            el('div', { class: 'strat-name' }, s.name),
            el('div', { class: 'strat-family' }, `${s.family} · ${paramStr(s.params)}`),
          ]),
          el('span', { class: `rank-badge ${s.rank === 1 ? 'top' : ''}` }, `#${s.rank}`),
        ]),

        el('div', {}, [
          el('span', { class: `risk-pill risk-${s.riskLevel}` }, `${s.riskLevel} risk`),
        ]),

        // BACKTEST metrics — clearly labelled.
        el('div', { class: 'section-label' }, '📊 Backtested (hypothetical)'),
        el('div', { class: 'metric-grid' }, [
          metric(fmtPct(bt.expectedReturnPct), 'Exp. return/yr', bt.expectedReturnPct),
          metric(fmtNum(bt.sharpe), 'Sharpe', bt.sharpe),
          metric(fmtPct(bt.maxDrawdownPct), 'Max DD', bt.maxDrawdownPct),
          metric(`${fmtNum(bt.winRatePct, 0)}%`, 'Win rate'),
          metric(fmtNum(bt.profitFactor), 'Profit factor', bt.profitFactor - 1),
          metric(String(bt.trades), 'Trades'),
        ]),

        el('div', { class: 'section-label' }, 'Best / worst regime'),
        el('div', { class: 'regime-line' }, `✅ Best: ${s.bestRegime || '—'}  ·  ⚠ Worst: ${s.worstRegime || '—'}`),

        el('div', { class: 'section-label' }, 'Why it may work'),
        el('div', { class: 'strat-why' }, s.why || s.description),

        // Robustness mini-line.
        el('div', { class: 'regime-line' },
          `Robustness — IS Sharpe ${fmtNum(s.robustness.inSampleSharpe)} vs OOS ${fmtNum(s.robustness.outOfSampleSharpe)} · WF folds ${s.robustness.walkForwardPositiveFolds} · sensitivity ${fmtNum(s.robustness.paramSensitivity)}`),

        s.overfitWarning ? el('div', { class: 'overfit-warn' }, s.overfitWarning) : null,

        el('div', { class: 'strat-actions' }, [
          el('button', {
            class: 'btn btn-primary',
            'data-strategy': s.id,
            onclick: () => onDeploy(s.id),
          }, '🚀 Deploy to DEMO'),
        ]),
      ])
    );
  }
}

function metric(val, label, colorBy) {
  const cls = colorBy == null ? '' : colorBy > 0 ? 'm-good' : colorBy < 0 ? 'm-bad' : '';
  return el('div', { class: 'metric' }, [
    el('div', { class: `m-val ${cls}` }, val),
    el('div', { class: 'm-label' }, label),
  ]);
}

function paramStr(params) {
  if (!params) return '';
  return Object.entries(params).map(([k, v]) => `${k}:${v}`).join(' ');
}
