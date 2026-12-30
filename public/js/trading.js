// =============================================================================
//  trading.js (frontend) — account strip, demo positions, kill switch and the
//  approval gate. Every number comes from the server; nothing is worked out here.
// =============================================================================
import { api, $, el, fmtMoney, fmtPnl, fmtPrice, toast } from './api.js?v=4';

let gateStrategy = null;
let gateRun = null;

// ---- Account strip + positions -----------------------------------------------
export async function refreshPositions() {
  try {
    const data = await api.positions();
    renderStrip(data);
    renderPositions(data);
    return data;
  } catch { return null; /* transient: keep the last paint */ }
}

const pnlClass = (v) => (v > 0 ? 'm-good' : v < 0 ? 'm-bad' : '');
/** A thin bar under a figure: how much of a limit is left, or a goal is done. */
const bar = (pct, kind) => el('div', { class: `rs-bar ${kind}` }, el('i', { style: `width:${Math.max(0, Math.min(100, pct))}%` }));

function renderStrip({ rules: r, risk }) {
  const banner = $('#risk-banner');
  banner.hidden = !r.halted;
  const why = r.haltText || r.haltReason || 'trading is halted.';
  banner.textContent = `No new trades: ${why}`;

  const daily = r.dailyLossLimit, dd = r.trailingDrawdown, goal = r.profitTarget;
  const left = (value, limit) => { const p = value / limit * 100; return bar(p, p < 25 ? 'low' : p < 50 ? 'mid' : 'ok'); };
  const status = r.killSwitch ? 'Killed' : r.halted ? 'Halted' : r.lossStop.breached ? 'Done for today' : !r.session.open ? 'Closed' : 'Ready';
  const cells = [
    ['Demo balance', fmtMoney(r.netLiq), '', null],
    ['Today', fmtPnl(daily.dayPnl), pnlClass(daily.dayPnl), null],
    ['Daily loss left', fmtMoney(daily.remaining), '', left(daily.remaining, daily.limit)],
    ['Drawdown room', fmtMoney(dd.cushion), '', left(dd.cushion, dd.limit)],
    goal ? ['Profit target', `${fmtMoney(goal.profit)} of ${fmtMoney(goal.target)}`, 'rs-small', bar(goal.pct, 'goal')]
      : ['Profit target', 'None', '', null],
    ['Risk engine', status, r.halted || r.lossStop.breached ? 'm-bad' : r.session.open ? 'm-good' : '', null],
  ];
  $('#risk-panel').replaceChildren(...cells.map(([label, value, cls, extra]) =>
    el('div', { class: 'risk-stat' }, [
      el('div', { class: 'rs-label' }, label),
      el('div', { class: `rs-val ${cls}` }, value),
      extra,
    ])));
  $('#kill-btn').disabled = risk.killSwitch;
  $('#rearm-btn').hidden = !risk.killSwitch;
}

// 'stop-loss' -> 'Stop loss'
const reason = (r) => String(r || 'closed').replace(/[-_]/g, ' ').replace(/^./, (c) => c.toUpperCase());

function renderPositions({ positions, pending, earlierTrades }) {
  const tbody = $('#positions-table tbody');
  const cell = (text, cls = '') => el('td', { class: cls }, text);
  const rows = pending.map((o) => el('tr', {}, [
    cell(o.symbol), cell('long'), cell(String(o.qty)), cell('—'), cell('—'), cell('—'), cell('—'), cell('—'),
    cell('Waiting for next bar', 'pos-open'),
  ]));
  for (const p of positions.slice().reverse()) {
    const open = p.status === 'open';
    const pnl = open ? p.unrealizedPnl : p.pnl;
    rows.push(el('tr', {}, [
      cell(p.symbol), cell(p.side), cell(String(p.qty)), cell(fmtPrice(p.entry)), cell(fmtPrice(p.stop)),
      cell(fmtPrice(p.takeProfit)), cell(fmtPrice(open ? p.lastPrice : p.exit)),
      cell(fmtPnl(pnl), pnlClass(pnl)), cell(open ? 'Open' : reason(p.closeReason), open ? 'pos-open' : 'pos-closed'),
    ]));
  }
  if (!rows.length) rows.push(el('tr', {}, el('td', { colspan: '9', class: 'empty' }, 'No demo trades yet.')));
  tbody.replaceChildren(...rows);
  $('#earlier-trades').textContent = earlierTrades
    ? `${earlierTrades} older trade${earlierTrades === 1 ? '' : 's'} on generated prices ${earlierTrades === 1 ? 'is' : 'are'} kept in the records but not counted here.` : '';
}

// ---- Kill switch (admin) -------------------------------------------------------
export function wireRiskButtons(onChange) {
  const act = (id, call, message) => $(id).addEventListener('click', async () => {
    try { toast(message(await call()), id === '#kill-btn' ? 'bad' : 'good'); } catch (e) { toast(e.message, 'bad'); }
    onChange();
  });
  act('#kill-btn', api.kill, (r) => `Kill switch on. ${r.closed ?? 0} position(s) closed.`);
  act('#rearm-btn', api.rearm, () => 'Kill switch cleared. Any other limit that was hit still applies.');
}

// ---- Approval gate (admin) -----------------------------------------------------
export function wireGate(onDone) {
  const modal = $('#gate-modal');
  const close = () => { modal.hidden = true; gateStrategy = null; };
  modal.querySelectorAll('[data-close]').forEach((n) => n.addEventListener('click', close));
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !modal.hidden) close(); });

  $('#gate-reject').addEventListener('click', async () => {
    if (!gateStrategy) return;
    try { await api.reject(gateStrategy, 'Rejected at the gate'); toast('Rejected. It is in the audit trail.'); close(); }
    catch (e) { toast(e.message, 'bad'); }
    onDone();
  });
  $('#gate-approve').addEventListener('click', async () => {
    if (!gateStrategy) return;
    $('#gate-approve').disabled = true; // one click, one order
    try {
      await api.approve(gateStrategy, gateRun);
      toast('Approved. The demo order fills on the next 1-minute bar.', 'good');
      close();
      onDone();
    } catch (e) { toast(`Blocked: ${e.message}`, 'bad'); openGate(gateStrategy, gateRun); }
  });
}

const section = (title, rows) => el('div', { class: 'gate-section' }, [el('h4', {}, title), ...rows]);
const row = (k, v, cls = '') => el('div', { class: `gate-row ${cls}` }, [el('span', {}, k), el('strong', {}, String(v))]);
const points = (n) => `${fmtPrice(n)} pts`;

/** The sizing sum, line by line, so it can be checked by hand. */
function sizingRows({ sizing: z, specCheck, summary }) {
  if (!z) return [el('p', { class: 'hint' }, 'No size was worked out, because this setup is not tradable right now.')];
  const spec = !specCheck ? '' : specCheck.ok ? `$${specCheck.pointValue} per point, tick ${specCheck.tickSize}. Matches the lab.` : `$${specCheck.pointValue} per point. Does NOT match the lab.`;
  return [
    row('Entry (last price)', fmtPrice(z.entry)),
    row('Stop', `${fmtPrice(z.stop)} (${points(z.stopDistance)} away)`),
    row('Target', `${fmtPrice(z.takeProfit)} (${points(z.targetDistance)} away)`),
    row('Risk per contract', `(${fmtPrice(z.stopDistance)} + ${z.slippage} slippage) × $${z.pointValue} + ${fmtMoney(z.fee, 2)} fees = ${fmtMoney(z.riskPerContract, 2)}`),
    row('Budget for this trade', `${fmtMoney(z.riskBudget)}${z.tier === 'half' ? ' (half size, weaker setup)' : ''}`),
    row('Size', `${z.qty} ${summary.symbol}${z.cappedBy === 'contract limit' ? ' (held back by the contract limit)' : ''}`, 'gate-total'),
    row('Most it should lose at the stop', fmtMoney(z.riskAmount, 2), 'gate-total'),
    row('Profit at the target, after fees', fmtMoney(z.rewardAmount, 2)),
    specCheck ? row('TradingView says', spec, specCheck.ok ? '' : 'gate-bad') : null,
  ].filter(Boolean);
}

/** Open the gate: sizing, blocks and votes, fetched fresh each time. */
export async function openGate(strategyId, runId) {
  const modal = $('#gate-modal'), body = $('#gate-body'), approve = $('#gate-approve');
  body.innerHTML = '<p class="hint">Checking the trade...</p>';
  approve.disabled = true;
  modal.hidden = false;
  gateStrategy = strategyId;
  gateRun = runId;
  try {
    const g = await api.gate(strategyId, runId);
    if (gateStrategy !== strategyId) return; // closed or switched while loading
    const s = g.summary;
    const verdict = g.blocks.length
      ? el('div', { class: 'gate-verdict is-blocked' }, [el('strong', {}, 'This trade is blocked'), el('ul', {}, g.blocks.map((b) => el('li', {}, b)))])
      : el('div', { class: 'gate-verdict is-clear' }, el('strong', {}, `All checks passed: buy ${g.sizing?.qty ?? 0} ${s.symbol}`));
    body.replaceChildren(
      verdict,
      ...g.warnings.map((w) => el('div', { class: 'warn-note' }, w)),
      section('Position size', sizingRows(g)),
      section('Setup', [
        row('Setup', `#${s.rank} ${s.name}`),
        row('Contract and timeframe', `${s.symbol}, ${s.timeframe}`),
        row('Signal now', s.signalLong ? 'Buy' : 'None'),
        row('Checklist', s.confluence ? `${s.confluence.score} of ${s.confluence.max}, ${s.confluence.tierLabel}` : '—'),
        row('Prices', g.feed.note),
      ]),
      section('Account limits', [
        row('Following', g.account?.label || '—'),
        row('Daily loss left', fmtMoney(g.budget?.dailyLeft)),
        row('Drawdown room', fmtMoney(g.budget?.drawdownLeft)),
        row('News window', g.news.blocked ? 'Blocked' : 'Clear'),
      ]),
      section(`Agent votes: ${g.consensus.score}%, ${g.consensus.label}`,
        g.votes.map((v) => row(v.name, `${v.vote[0].toUpperCase()}${v.vote.slice(1)}, ${Math.round(v.confidence * 100)}% sure`))),
    );
    approve.disabled = g.blocks.length > 0;
  } catch (e) {
    body.replaceChildren(el('p', { class: 'research-status err' }, `Could not open the gate: ${e.message}`));
  }
}
