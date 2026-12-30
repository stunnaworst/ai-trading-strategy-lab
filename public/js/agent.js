// =============================================================================
//  agent.js (frontend) — the approving agent: what it is doing right now, who
//  approves trades, today's session on a 24-hour track, and why the last check
//  did or did not lead to a trade. Everything comes from /api/agent/status.
// =============================================================================
import { api, $, el, toast } from './api.js?v=3';

const TONE = {
  watching: 'good', holding: 'accent', ordering: 'accent', manual: 'accent',
  news: 'warn', closing: 'warn', paused: 'warn', tradingview: 'warn',
  stopped: 'bad', feed: 'bad', closed: 'dim',
};
const DAY = 1440;
const OPEN_MIN = 18 * 60; // the session starts at 6:00 PM ET
const place = (minOfDay) => ((minOfDay - OPEN_MIN + DAY) % DAY) / DAY * 100;
const clockET = (iso) => new Date(iso).toLocaleTimeString('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit' });
const hour12 = (hhmm) => { const [h, m] = hhmm.split(':').map(Number); return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`; };

let last = null;

// ---- Session track: 6 PM to 5 PM ET -------------------------------------------
function track({ session, news }) {
  const [h, m] = session.flattenAt.split(':').map(Number);
  const flat = place(h * 60 + m);
  const now = session.minutesIntoSession / DAY * 100;
  const tick = (min, label, cls = '') => el('span', { class: `st-tick ${cls}`, style: `left:${place(min)}%` }, label);
  return el('div', { class: `session-track ${session.open ? '' : 'is-shut'}` }, [
    el('div', { class: 'st-bar' }, [
      el('i', { class: 'st-open', style: `width:${flat}%` }),
      session.open ? el('i', { class: 'st-done', style: `width:${Math.min(now, flat)}%` }) : null,
      news ? el('i', { class: 'st-news', style: `left:${place(news.startMin)}%;width:${Math.max(0, Math.min(place(news.endMin), flat) - place(news.startMin))}%`, title: `News window ${news.startET} to ${news.endET}` }) : null,
      session.open ? el('b', { class: 'st-now', style: `left:${now}%`, title: 'Now' }) : null,
    ]),
    el('div', { class: 'st-ticks', 'aria-hidden': 'true' }, [
      tick(OPEN_MIN, '6 PM', 'first'), tick(0, '12 AM'), tick(6 * 60, '6 AM'), tick(12 * 60, '12 PM'),
      tick(h * 60 + m, `${hour12(session.flattenAt)} close`, 'last'),
    ]),
    el('p', { class: 'hint st-key' }, [
      el('span', { class: 'key key-open' }, 'Agent can trade'),
      news ? el('span', { class: 'key key-news' }, `News, no trades (${hour12(news.startET.slice(0, 5))} to ${hour12(news.endET.slice(0, 5))})`) : null,
      el('span', {}, session.earlyClose ? 'Early close today. Times in New York.' : 'Sunday to Friday. Times in New York.'),
    ]),
  ]);
}

// ---- Last check: one row per setup, one column per contract ---------------------
function decisionTable(d, symbols) {
  if (!d) return el('p', { class: 'empty' }, 'The first check runs when the next 5-minute bar finishes.');
  const names = [...new Set(d.setups.map((s) => s.name))];
  const cell = (s) => {
    if (!s) return el('td', { class: 'empty' }, '—');
    const kind = s.approved ? 'is-yes' : s.buySignal ? 'is-near' : '';
    return el('td', { class: `verdict ${kind}` }, [
      el('span', { class: 'v-main' }, s.verdict),
      el('span', { class: 'v-sub' }, `${s.checks}/7 checks, ${s.vote}% vote`),
    ]);
  };
  return el('div', { class: 'positions-wrap' }, el('table', { class: 'decision-table' }, [
    el('thead', {}, el('tr', {}, [el('th', { scope: 'col' }, 'Setup'), ...symbols.map((s) => el('th', { scope: 'col' }, s))])),
    el('tbody', {}, names.map((n) => el('tr', {}, [
      el('th', { scope: 'row' }, n), ...symbols.map((sym) => cell(d.setups.find((s) => s.name === n && s.symbol === sym))),
    ]))),
  ]));
}

function render(a) {
  const tone = TONE[a.state] || 'dim';
  $('#agent-section').dataset.tone = tone;
  $('#agent-headline').textContent = a.headline;
  $('#agent-detail').textContent = a.detail;
  $('#agent-next').textContent = [
    a.nextCheckAt ? `Next check ${clockET(a.nextCheckAt)} ET` : null,
    `${a.tradesToday} trade${a.tradesToday === 1 ? '' : 's'} this session`,
  ].filter(Boolean).join(' · ');
  document.querySelectorAll('[data-approval]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.approval === a.mode)));
  $('#agent-who').textContent = a.mode === 'agent' ? 'The agent approves demo trades' : 'The admin approves demo trades';
  $('#agent-track').replaceChildren(track(a));
  const d = a.lastDecision;
  $('#agent-last').textContent = d ? `Last check ${clockET(d.at)} ET` : 'Last check';
  $('#agent-summary').textContent = d?.summary || '';
  $('#agent-decision').replaceChildren(decisionTable(d, a.rules.symbols));
}

/** Refresh now. Calls onDecision when a new check has finished since last time. */
async function refresh(onDecision) {
  let a;
  try { a = await api.agent(); } catch { return; } // keep the last paint
  const fresh = last && a.lastDecision?.runId !== last.lastDecision?.runId;
  last = a;
  render(a);
  if (fresh) onDecision();
}

/** @param {function} onDecision  runs after the agent finishes a new check */
export function startAgentPanel(onDecision) {
  document.querySelectorAll('[data-approval]').forEach((b) => b.addEventListener('click', async () => {
    try {
      last = await api.agentMode(b.dataset.approval);
      render(last);
      toast(last.mode === 'agent' ? 'The agent approves demo trades.' : 'You approve demo trades. The agent only watches.', 'good');
      onDecision();
    } catch (e) { toast(e.message, 'bad'); }
  }));
  setInterval(() => refresh(onDecision), 10_000);
  return refresh(onDecision);
}
