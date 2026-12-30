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
          s.setupLabel ? el('span', { class: 'setup-pill' }, s.setupLabel) : null,
        ]),
        // NASDAQ/NQ setup this strategy proxies (KB 07).
        s.nqSetup ? el('div', { class: 'strat-setup hint' }, `Index setup: ${s.nqSetup}`) : null,

        // CONFLUENCE — the KB 7-point checklist (the backbone of "most confident").
        confluenceBlock(s.confluence),

        // BACKTEST metrics — clearly labelled.
        el('div', { class: 'section-label' }, ['Backtest ', el('span', { class: 'tag tag-backtest' }, 'HYPOTHETICAL')]),
        el('div', { class: 'metric-grid' }, [
          metric(fmtPct(bt.expectedReturnPct), 'Exp. return/yr', bt.expectedReturnPct),
          metric(fmtNum(bt.sharpe), 'Sharpe', bt.sharpe),
          metric(fmtPct(bt.maxDrawdownPct), 'Max DD', bt.maxDrawdownPct),
          metric(`${fmtNum(bt.winRatePct, 0)}%`, 'Win rate'),
          metric(fmtNum(bt.profitFactor), 'Profit factor', bt.profitFactor - 1),
          metric(String(bt.trades), 'Trades'),
        ]),

        el('div', { class: 'section-label' }, 'Best / worst regime'),
        el('div', { class: 'regime-line' }, `Best: ${s.bestRegime || '—'} · Worst: ${s.worstRegime || '—'}`),

        el('div', { class: 'section-label' }, 'Why it may work'),
        el('div', { class: 'strat-why' }, s.why || s.description),

        // Robustness mini-line.
        el('div', { class: 'regime-line' },
          `Robustness — IS Sharpe ${fmtNum(s.robustness.inSampleSharpe)} vs OOS ${fmtNum(s.robustness.outOfSampleSharpe)} · WF folds ${s.robustness.walkForwardPositiveFolds} · sensitivity ${fmtNum(s.robustness.paramSensitivity)}`),

        s.overfitWarning ? el('div', { class: 'overfit-warn' }, s.overfitWarning) : null,

        el('div', { class: 'strat-actions' }, [
          el('button', {
            class: `btn ${s.rank === 1 ? 'btn-primary' : ''}`,
            'data-strategy': s.id,
            onclick: () => onDeploy(s.id),
          }, 'Review and deploy to DEMO'),
        ]),
      ])
    );
  }
}

/**
 * Render the KB 7-point confluence checklist for a strategy card:
 * the score (x/7), the size tier (FULL/HALF/NO-TRADE), and each check with a
 * pass/fail mark, the plain-English detail, and the KB citation it came from.
 */
function confluenceBlock(conf) {
  if (!conf) return null;
  const tierClass = conf.tier === 'full' ? 'tier-full' : conf.tier === 'half' ? 'tier-half' : 'tier-none';
  return el('div', { class: 'confluence-block' }, [
    el('div', { class: 'section-label' }, 'Confluence, 7-point checklist'),
    el('div', { class: 'confluence-head' }, [
      el('span', { class: `confluence-score ${tierClass}` }, `${conf.score}/${conf.max}`),
      el('span', { class: `tier-pill ${tierClass}` }, conf.tierLabel),
    ]),
    el('ul', { class: 'confluence-checks' },
      (conf.checks || []).map((c) =>
        el('li', { class: c.pass ? 'chk-pass' : 'chk-fail', title: c.kb ? `KB: ${c.kb}` : '' }, [
          el('span', { class: 'chk-mark' }, c.pass ? '✓' : '✗'),
          el('span', { class: 'chk-label' }, c.label),
          c.kb ? el('span', { class: 'chk-kb' }, c.kb) : null,
        ])
      )
    ),
  ]);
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
