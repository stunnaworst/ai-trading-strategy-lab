// =============================================================================
//  sizing.js (frontend) — how big a trade may be right now, per contract, and
//  the rule behind it. The server does the sums (/api/risk/sizing).
// =============================================================================
import { api, $, el, fmtMoney } from './api.js?v=3';

const qty = (z, max) => el('td', { class: 'num' }, z.qty
  ? [el('strong', {}, String(z.qty)), el('span', { class: 'v-sub' }, `${fmtMoney(Math.round(z.risk))} at the stop`)]
  : [el('strong', { class: 'dimmed' }, '0'), el('span', { class: 'v-sub' }, max === 0 ? 'not allowed' : 'one is too big')]);

function render(s) {
  const b = s.budget;
  const planned = Math.min(b.perTrade * s.maxLosses, s.dailyLossLimit);
  const share = (n) => `${(n / s.dailyLossLimit * 100).toFixed(1)}%`;
  $('#size-lead').replaceChildren(
    el('strong', { class: 'size-figure' }, fmtMoney(Math.floor(b.allowedRisk))),
    el('span', {}, 'is the most the next trade may lose, fees included.'),
  );
  $('#size-limit').replaceChildren(
    el('div', { class: 'limit-bar', role: 'img', 'aria-label': `${s.maxLosses} full losses use ${fmtMoney(planned)} of the ${fmtMoney(s.dailyLossLimit)} daily limit` }, [
      ...Array.from({ length: s.maxLosses }, (_, i) => el('i', { style: `width:${share(b.perTrade)}` }, `Loss ${i + 1}`)),
      el('span', {}, `${fmtMoney(s.dailyLossLimit - planned)} spare`),
    ]),
    el('p', { class: 'hint' }, `Trading stops after ${s.maxLosses} losses. At full size they cost ${fmtMoney(planned)}, inside the ${fmtMoney(s.dailyLossLimit)} daily limit.`),
  );
  $('#size-table tbody').replaceChildren(...s.contracts.map((c) => el('tr', {}, [
    el('th', { scope: 'row' }, c.symbol),
    ...(c.ready ? [
      el('td', { class: 'num' }, `${c.stopPoints} pts`),
      el('td', { class: 'num' }, fmtMoney(c.riskPerContract, 2)),
      qty(c.full, c.max), qty(c.half, c.max),
    ] : [el('td', { colspan: '4', class: 'empty' }, 'Waiting for prices')]),
  ])));
  $('#size-how').textContent = `Risk per contract = (stop + one tick of slippage) × dollars per point + fees. The stop is twice the recent 5-minute range (ATR). `
    + `The budget is the smaller of ${s.dailyPct}% of the daily limit (${fmtMoney(Math.round(b.byDaily))}) and ${s.drawdownPct}% of the drawdown room (${fmtMoney(Math.round(b.byDrawdown))}), and never more than what is left today. Full size needs 5 of 7 checks, half size needs 3.`;
}

export async function refreshSizing() {
  try { render(await api.sizing()); } catch { /* keep the last paint */ }
}
export function startSizingPanel() {
  setInterval(refreshSizing, 30_000);
  return refreshSizing();
}
