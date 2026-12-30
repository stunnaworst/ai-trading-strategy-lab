// =============================================================================
//  strategies.js (frontend) — Ranked setup cards: the signal right now, the
//  7-point checklist behind the size, and why the setup might work. There are no
//  performance figures here: the demo record is the only track record.
// =============================================================================
import { $, el } from './api.js?v=3';

/**
 * @param {Array} strategies
 * @param {function} onDeploy  called with strategyId when "Review" is clicked
 */
export function renderStrategies(strategies, onDeploy) {
  const root = $('#strategies');
  root.innerHTML = '';
  for (const s of strategies) {
    root.append(
      el('article', { class: `strategy-card ${s.rank === 1 ? 'rank-1' : ''}`, 'aria-label': `Strategy: ${s.name}` }, [
        el('div', { class: 'strat-head' }, [
          el('div', {}, [
            el('div', { class: 'strat-name' }, s.name),
            el('div', { class: 'strat-family' }, `${s.family} · ${paramStr(s.params)}`),
          ]),
          el('span', { class: `rank-badge ${s.rank === 1 ? 'top' : ''}` }, `#${s.rank}`),
        ]),

        el('div', { class: 'strat-signal' }, [
          el('span', { class: `signal ${s.signal === 'long' ? 'is-long' : ''}` }, s.signal === 'long' ? 'Buy signal' : 'No signal'),
          s.setupLabel ? el('span', { class: 'setup-pill' }, s.setupLabel) : null,
          s.consensus ? el('span', { class: 'setup-pill' }, `${s.consensus.score}% agent vote`) : null,
        ]),
        // NASDAQ/NQ setup this strategy proxies (KB 07).
        s.nqSetup ? el('div', { class: 'strat-setup hint' }, `Based on: ${s.nqSetup}`) : null,

        // CONFLUENCE — the KB 7-point checklist (the backbone of "most confident").
        confluenceBlock(s.confluence),

        el('div', { class: 'section-label' }, 'Why it may work'),
        el('div', { class: 'strat-why' }, s.why || s.description),

        el('div', { class: 'strat-actions' }, [
          el('button', {
            class: `btn ${s.rank === 1 ? 'btn-primary' : ''}`,
            'data-strategy': s.id,
            onclick: () => onDeploy(s.id),
          }, 'Review this trade'),
        ]),
      ])
    );
  }
}

/**
 * Render the KB 7-point confluence checklist for a strategy card:
 * the score (x/7), the size tier (FULL/HALF/NO-TRADE), and each check with a
 * pass/fail mark. Hover a line for the knowledge-base note it came from.
 */
function confluenceBlock(conf) {
  if (!conf) return null;
  const tierClass = conf.tier === 'full' ? 'tier-full' : conf.tier === 'half' ? 'tier-half' : 'tier-none';
  return el('div', { class: 'confluence-block' }, [
    el('div', { class: 'section-label' }, 'Checklist'),
    el('div', { class: 'confluence-head' }, [
      el('span', { class: `confluence-score ${tierClass}` }, `${conf.score}/${conf.max}`),
      el('span', { class: `tier-pill ${tierClass}` }, conf.tierLabel),
    ]),
    el('ul', { class: 'confluence-checks' },
      (conf.checks || []).map((c) =>
        el('li', { class: c.pass ? 'chk-pass' : 'chk-fail', title: c.kb ? `KB: ${c.kb}` : '' }, [
          el('span', { class: 'chk-mark' }, c.pass ? '✓' : '✗'),
          el('span', { class: 'chk-label' }, c.label),
        ])
      )
    ),
  ]);
}

function paramStr(params) {
  if (!params) return '';
  return Object.entries(params).map(([k, v]) => `${k}:${v}`).join(' ');
}
