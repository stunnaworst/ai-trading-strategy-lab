// =============================================================================
//  trading.js (frontend) — Approval Gate modal, DEMO positions table, risk
//  panel, kill switch, and the simulated live-tick loop.
// =============================================================================
import { api, $, el, fmtMoney, fmtNum, fmtPct, toast } from './api.js';

let tickTimer = null;
let currentGateStrategy = null;

// ---- Risk panel + positions ------------------------------------------------
export async function refreshPositions() {
  try {
    const data = await api.positions();
    renderRiskPanel(data.risk);
    renderPositions(data.positions);
    return data;
  } catch (e) { /* ignore transient */ }
}

function renderRiskPanel(risk) {
  const root = $('#risk-panel');
  root.innerHTML = '';
  if (risk.halted) {
    const banner = el('div', { class: 'risk-banner' },
      risk.killSwitch ? 'Kill switch engaged. All demo trading is halted.' :
        `Trading halted: ${risk.haltReason}.`);
    root.parentElement.querySelector('.risk-banner')?.remove();
    root.before(banner);
  } else {
    root.parentElement.querySelector('.risk-banner')?.remove();
  }
  const stats = [
    [fmtMoney(risk.equity), 'Demo equity'],
    [fmtPct(risk.dailyPnlPct), 'Daily P&L'],
    [`${risk.riskPerTradePct}%`, 'Risk / trade'],
    [`ATR×${risk.atrStopMultiple}`, 'Stop distance'],
    [`${risk.dailyLossLimitPct}%`, 'Engine loss limit'],
    [risk.halted ? 'Halted' : 'Armed', 'Risk engine'],
  ];
  for (const [v, l] of stats) {
    root.append(el('div', { class: `risk-stat ${l === 'Risk engine' && risk.halted ? 'risk-halted' : ''}` }, [
      el('div', { class: `rs-val ${l === 'Daily P&L' ? (risk.dailyPnlPct > 0 ? 'm-good' : risk.dailyPnlPct < 0 ? 'm-bad' : '') : ''}` }, v),
      el('div', { class: 'rs-label' }, l),
    ]));
  }
}

function renderPositions(positions) {
  const tbody = $('#positions-table tbody');
  tbody.innerHTML = '';
  if (!positions.length) {
    tbody.append(el('tr', {}, el('td', { colspan: '9', class: 'empty' },
      'No demo positions yet. Approve a strategy to deploy.')));
    return;
  }
  for (const p of positions.slice().reverse()) {
    const pnl = p.status === 'open' ? p.unrealizedPnl : p.pnl;
    tbody.append(el('tr', {}, [
      el('td', {}, p.symbol),
      el('td', {}, p.side),
      el('td', {}, fmtNum(p.qty, 3)),
      el('td', {}, fmtNum(p.entry)),
      el('td', {}, fmtNum(p.stop)),
      el('td', {}, fmtNum(p.takeProfit)),
      el('td', {}, p.lastPrice ? fmtNum(p.lastPrice) : (p.exit ? fmtNum(p.exit) : '—')),
      el('td', { class: pnl > 0 ? 'm-good' : pnl < 0 ? 'm-bad' : '' }, pnl == null ? '—' : fmtMoney(pnl)),
      el('td', { class: p.status === 'open' ? 'pos-open' : 'pos-closed' },
        p.status === 'open' ? 'OPEN' : (p.closeReason || 'closed')),
    ]));
  }
}

// ---- Live tick loop (simulated DEMO feed) ----------------------------------
export function startTickLoop() {
  if (tickTimer) return;
  tickTimer = setInterval(async () => {
    try {
      await api.tick();
      await refreshPositions();
    } catch { /* ignore */ }
  }, 1500);
}
export function stopTickLoop() { clearInterval(tickTimer); tickTimer = null; }

// ---- Kill switch / reset ---------------------------------------------------
export function wireRiskButtons(onChange) {
  $('#kill-btn').addEventListener('click', async () => {
    const r = await api.kill();
    toast(`Kill switch engaged — ${r.closed} position(s) closed.`, 'bad');
    await refreshPositions();
    onChange?.();
  });
  $('#reset-risk-btn').addEventListener('click', async () => {
    await api.resetRisk();
    toast('Risk controls re-armed.', 'good');
    await refreshPositions();
    onChange?.();
  });
}

// ---- Approval Gate modal ---------------------------------------------------
export function wireGate(onDeployed) {
  const modal = $('#gate-modal');
  const close = () => { modal.hidden = true; currentGateStrategy = null; };

  modal.querySelectorAll('[data-close]').forEach((n) => n.addEventListener('click', close));
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !modal.hidden) close(); });

  $('#gate-reject').addEventListener('click', async () => {
    if (!currentGateStrategy) return;
    await api.reject(currentGateStrategy, 'User rejected at gate');
    toast('Deployment rejected (logged to audit).');
    close();
    onDeployed?.();
  });

  $('#gate-approve').addEventListener('click', async () => {
    if (!currentGateStrategy) return;
    try {
      const r = await api.approve(currentGateStrategy, 'Zachary');
      toast(`Approved & deployed "${r.deployment.strategyName}" to DEMO.`, 'good');
      close();
      startTickLoop();
      onDeployed?.();
    } catch (e) {
      toast(`Deploy blocked: ${e.message}`, 'bad');
    }
  });
}

/** Open the gate for a strategy: fetch summary + risk checks + votes first. */
export async function openGate(strategyId) {
  const modal = $('#gate-modal');
  const body = $('#gate-body');
  body.innerHTML = '<p class="hint">Loading gate…</p>';
  modal.hidden = false;
  currentGateStrategy = strategyId;

  try {
    const g = await api.gate(strategyId);
    body.innerHTML = '';
    const s = g.summary;
    // Summary
    body.append(section('Summary', [
      row('Strategy', `${s.name} (${s.family})`),
      row('Instrument', `${s.symbol} · ${s.dataSource}`),
      row('Rank / risk', `#${s.rank} · ${s.riskLevel}`),
      row('Exp. return/yr (backtest)', fmtPct(s.expectedReturnPct)),
      row('Max drawdown (backtest)', fmtPct(s.maxDrawdownPct)),
      row('Sharpe (backtest)', fmtNum(s.sharpe)),
    ]));
    if (s.overfitWarning) body.append(el('div', { class: 'overfit-warn' }, s.overfitWarning));

    // Risk checks
    const rc = g.riskChecks;
    body.append(section('Risk checks', [
      row('Engine', rc.halted ? `HALTED (${rc.haltReason})` : 'Armed & ready'),
      row('Risk per trade', `${rc.riskPerTradePct}% (ATR×${rc.atrStopMultiple} stop)`),
      row('Daily loss limit', `${rc.dailyLossLimitPct}% (current ${fmtPct(rc.dailyPnlPct)})`),
      row('Demo equity', fmtMoney(rc.equity)),
    ]));

    // Prop-rule pre-checks (D12) — demo-enforced; informs the approval decision.
    const pc = g.propChecks;
    if (pc) {
      const propRows = [
        row('Account', pc.account ? `${pc.account.label}` : '—'),
        row('Trailing DD cushion', pc.trailingCushion == null ? '—' : fmtMoney(pc.trailingCushion)),
        row('Daily loss remaining', pc.dailyLossRemaining == null ? '—' : fmtMoney(pc.dailyLossRemaining)),
      ];
      for (const b of pc.blocks || []) propRows.push(el('div', { class: 'overfit-warn' }, `BLOCK: ${b}`));
      for (const w of pc.warnings || []) propRows.push(el('div', { class: 'hint' }, `⚠ ${w}`));
      body.append(section('Prop-rule pre-checks (demo-enforced)', propRows));
    }

    // Votes
    body.append(section(`Agent votes — consensus ${g.consensus.score}% (${g.consensus.label})`,
      g.votes.map((v) => row(v.name, `${v.vote.toUpperCase()} (${Math.round(v.confidence * 100)}%)`))));

    $('#gate-approve').disabled = rc.halted;
  } catch (e) {
    body.innerHTML = `<p class="research-status err">Could not open gate: ${e.message}</p>`;
  }
}

function section(title, rows) {
  return el('div', { class: 'gate-section' }, [el('h4', {}, title), ...rows]);
}
function row(k, v) {
  return el('div', { style: 'display:flex;justify-content:space-between;gap:12px;font-size:13px;padding:3px 0;border-bottom:1px solid var(--border-soft)' },
    [el('span', { style: 'color:var(--text-muted)' }, k), el('strong', {}, String(v))]);
}
