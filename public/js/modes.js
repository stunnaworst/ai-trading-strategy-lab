// =============================================================================
//  modes.js (frontend) — what demo, challenge and live each mean here.
// =============================================================================
import { $, el } from './api.js?v=4';

const MODES = [
  {
    title: 'Demo', tag: ['tag-real', 'ON'],
    points: [
      'Real futures prices. The agent approves trades, or you do. No real orders.',
      'NQ, MNQ, ES and MES count as one market. You cannot be long one and short another.',
      'Setups only buy for now. Results are after typical commissions and exchange fees.',
      'Stops and limits are checked once per 1-minute bar, so a fast move can fill worse than the stop.',
    ],
  },
  {
    title: 'Challenge', tag: ['tag-demo', 'RULES ONLY'],
    points: [
      'Add the account and enter its rules, then practise them on the demo.',
      'Orders in the real challenge are still placed by you.',
    ],
  },
  {
    title: 'Live', tag: ['tag-none', 'LOCKED'],
    points: [
      'You can save a live account and its rules. The lab cannot send it an order.',
      'Unlocking it would need a broker connection, a tested demo record and your decision.',
    ],
  },
];

export function renderModes() {
  $('#modes-explainer').replaceChildren(...MODES.map((m) => el('div', { class: 'mode-card' }, [
    el('h4', {}, [m.title, el('span', { class: `tag ${m.tag[0]}` }, m.tag[1])]),
    el('ul', {}, m.points.map((b) => el('li', {}, b))),
  ])));
}
