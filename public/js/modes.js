// =============================================================================
//  modes.js (frontend) — Renders the Modes explainer cards (what each mode is
//  and what it will require). Phase 1 = DEMO active; PAPER & LIVE are scaffolding
//  only, with the Canadian broker/exchange facts surfaced honestly.
// =============================================================================
import { $, el } from './api.js';

const MODES = [
  {
    key: 'demo', title: 'DEMO', badge: 'ACTIVE', locked: false,
    desc: 'Everything on this page. Synthetic prices (or history you upload), full agent pipeline, real server-side risk controls, and simulated demo trades.',
    bullets: [
      'No API keys required.',
      'Orders are simulated — nothing is sent to any broker.',
      'Risk engine, kill switch, and audit trail are fully live.',
    ],
  },
  {
    key: 'paper', title: 'PAPER / TESTNET', badge: 'PHASE 2', locked: true,
    desc: 'Practice execution against free paper/testnet venues once API keys are connected (backend env only).',
    bullets: [
      'Alpaca paper trading — free, key-based (US stocks).',
      'Binance Testnet (testnet.binance.vision) — free virtual funds (crypto).',
      'Keys stored only in backend env/vault; trade-only; never exposed to the browser.',
    ],
  },
  {
    key: 'live', title: 'LIVE', badge: 'PHASE 3', locked: true,
    desc: 'Real-money execution — unlocks only after a safety checklist. Canadian-compliance facts baked in:',
    bullets: [
      'Kraken (Payward Canada Inc., OSC/FINTRAC-registered) — best Canadian-compliant live crypto path; trade-only, IP-restricted keys.',
      'Questrade API order placement is partner-developers ONLY (retail = data/quotes only).',
      'Interactive Brokers Canada: CIRO rule DMR 3200 prohibits programmatic order submission for CANADIAN products by residents (paper API ok for practice).',
      'Withdrawals never enabled; stop-loss, daily-loss limit & kill switch mandatory.',
    ],
  },
];

export function renderModes() {
  const root = $('#modes-explainer');
  root.innerHTML = '';
  for (const m of MODES) {
    root.append(el('div', { class: `mode-card ${m.locked ? 'locked' : ''}` }, [
      el('h4', {}, [m.title, el('span', { class: 'tag ' + (m.locked ? 'tag-none' : 'tag-real') }, m.badge)]),
      el('p', { class: 'hint' }, m.desc),
      el('ul', {}, m.bullets.map((b) => el('li', {}, b))),
    ]));
  }
}
