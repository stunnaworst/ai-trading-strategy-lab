// =============================================================================
//  agents.js (frontend) — Renders the agent cards, the votes panel, the
//  consensus meter, and the "How the AI decided" chains.
// =============================================================================
import { $, el, fmtNum } from './api.js?v=2';

/** Render all agent cards (inputs → reasoning → outputs). */
export function renderAgents(agents) {
  const root = $('#agents');
  root.innerHTML = '';
  for (const a of agents) {
    root.append(
      el('article', { class: 'agent-card', tabindex: '0', 'aria-label': `Agent: ${a.name}` }, [
        el('div', { class: 'agent-head' }, [
          el('span', { class: 'agent-name' }, a.name),
          el('span', { class: 'agent-status tag tag-real' }, a.status === 'done' ? 'done' : a.status),
        ]),
        el('div', { class: 'agent-io' }, [
          el('span', { class: 'io-label' }, 'Inputs '),
          el('span', {}, summarize(a.inputs)),
        ]),
        el('div', { class: 'agent-reason' }, a.reasoning),
        el('div', { class: 'agent-io' }, [
          el('div', { class: 'io-label' }, 'Outputs'),
          renderKV(a.outputs),
        ]),
      ])
    );
  }
}

/** Render the consensus meter + per-agent votes. */
export function renderVotes(votes, consensus) {
  const cRoot = $('#consensus');
  cRoot.innerHTML = '';
  cRoot.append(
    el('div', { class: 'consensus-score' }, `${consensus.score}%`),
    el('div', { class: 'consensus-label' }, consensus.label),
    el('div', { class: 'consensus-meter' }, [
      el('div', { class: 'consensus-needle', style: `left: calc(${consensus.score}% - 2px)` }),
    ]),
    el('div', { class: 'consensus-breakdown' },
      `${consensus.approve} approve · ${consensus.hold} hold · ${consensus.reject} reject`)
  );

  const vRoot = $('#votes');
  vRoot.innerHTML = '';
  for (const v of votes) {
    vRoot.append(
      el('div', { class: 'vote-row' }, [
        el('span', { class: 'vote-agent' }, v.name),
        el('span', { class: `vote-pill vote-${v.vote}` }, `${v.vote} ${Math.round(v.confidence * 100)}%`),
        el('span', { class: 'vote-reason' }, v.reason || v.reasoning),
      ])
    );
  }
}

/**
 * "How the AI decided" — build an input→reasoning→output chain for the key
 * decisions (regime, top strategy selection, deploy recommendation).
 */
export function renderHowDecided(result) {
  const root = $('#how-decided');
  root.innerHTML = '';
  const top = result.ranking?.[0];
  const topCard = result.strategies?.find((s) => s.id === top?.id);

  const chains = [
    {
      title: 'Regime decision',
      steps: [
        ['Input', `TradingView ${result.timeframe} bars for ${result.symbol}: 50-bar average slope and ATR`],
        ['Reasoning', result.agents.find((a) => a.id === 'regime')?.reasoning],
        ['Output', `Regime = ${result.regime?.label}`],
      ],
    },
    {
      title: 'Top setup',
      steps: [
        ['Input', `${result.strategies?.length} setups: checklist, market regime and current signal`],
        ['Reasoning', result.agents.find((a) => a.id === 'ranking')?.reasoning],
        ['Output', top ? `Ranked #1: ${top.name} (score ${top.composite})` : '—'],
      ],
    },
    {
      title: 'Trade recommendation',
      steps: [
        ['Input', `${result.votes?.length ?? 0} agent votes on ${top?.name || 'top strategy'}`],
        ['Reasoning', `Weighted approval = ${result.consensus.score}%. ${result.consensus.approve} approve / ${result.consensus.hold} hold / ${result.consensus.reject} reject.`],
        ['Output', `${result.consensus.label}. ${topCard?.signal === 'long' ? '' : 'There is no buy signal right now, so it cannot trade. '}Nothing opens without your approval.`],
      ],
    },
  ];

  for (const c of chains) {
    root.append(
      el('div', { class: 'decision-chain' }, [
        el('h4', {}, c.title),
        ...c.steps.map(([label, text]) =>
          el('div', { class: 'chain-step' }, [
            el('span', { class: 'arrow' }, '→'),
            el('span', {}, [el('strong', {}, `${label}: `), text || '—']),
          ])
        ),
      ])
    );
  }
}

// ---- helpers ----
function summarize(obj) {
  if (!obj) return '—';
  return Object.entries(obj)
    .map(([k, v]) => `${k}=${fmtVal(v)}`)
    .join(', ');
}

function renderKV(obj) {
  if (!obj || typeof obj !== 'object') return el('div', { class: 'kv' }, String(obj));
  const wrap = el('div', { class: 'kv' });
  // A list of results (e.g. every ranked strategy): one readable line per item.
  if (Array.isArray(obj)) {
    obj.forEach((item) => wrap.append(el('span', { class: 'kv-list' }, fmtVal(item))));
    return wrap;
  }
  for (const [k, v] of Object.entries(obj)) {
    if (Array.isArray(v)) {
      wrap.append(el('span', {}, [el('b', {}, `${k}: `), `${v.length} item(s)`]));
    } else if (v && typeof v === 'object') {
      wrap.append(el('span', {}, [el('b', {}, `${k}: `), fmtVal(v)]));
    } else {
      wrap.append(el('span', {}, [el('b', {}, `${k}: `), fmtVal(v)]));
    }
  }
  return wrap;
}

function fmtVal(v) {
  if (v == null) return '—';
  if (typeof v === 'number') return fmtNum(v, 2).replace(/\.00$/, '');
  if (typeof v === 'boolean') return v ? 'yes' : 'no';
  if (typeof v === 'object') {
    // Name first, then the first few plain values. Never raw JSON.
    const facts = Object.entries(v)
      .filter(([k, x]) => !['id', 'name'].includes(k) && x != null && typeof x !== 'object')
      .slice(0, 4).map(([k, x]) => `${k} ${fmtVal(x)}`);
    return [v.name, ...facts].filter(Boolean).join(', ');
  }
  return String(v);
}
