// =============================================================================
//  journal.js (frontend) — renders the daily trading journal panel.
//  Read-only view of /api/journal/today. All content comes from the server's
//  real audit log + demo trade book (nothing is invented client-side).
// =============================================================================
import { api, $, fmtMoney, fmtPnl, toast } from './api.js?v=2';

const esc = (s) => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const pnlClass = (n) => (n > 0 ? 'jr-win' : n < 0 ? 'jr-loss' : 'jr-flat');

function renderJournal(j) {
  if (!j || !j.ok) return '<p class="muted">Journal unavailable.</p>';
  const s = j.summary;
  const parts = [];

  // --- Performance summary ---
  parts.push(`
    <div class="jr-summary">
      <div class="jr-kpi"><span>Net P&amp;L</span><strong class="${pnlClass(s.netPnl)}">${fmtPnl(s.netPnl)}</strong></div>
      <div class="jr-kpi"><span>Record</span><strong>${s.wins}W / ${s.losses}L${s.scratches ? ` / ${s.scratches}S` : ''}</strong></div>
      <div class="jr-kpi"><span>Win rate</span><strong>${s.tradesClosed ? `${s.winRatePct}%` : '—'}</strong></div>
      <div class="jr-kpi"><span>Closed / open</span><strong>${s.tradesClosed} / ${s.stillOpen}</strong></div>
      <div class="jr-kpi"><span>Audit events</span><strong>${s.auditEvents}</strong></div>
      ${s.halted ? `<div class="jr-kpi"><span>Status</span><strong class="jr-loss">HALTED: ${esc(s.haltReason)}</strong></div>` : ''}
    </div>
    <p class="muted jr-disclaimer">${esc(j.disclaimer)}</p>
  `);

  // --- Trades table ---
  if (j.trades.length) {
    const rows = j.trades.map((t, i) => `
      <tr>
        <td>${i + 1}</td>
        <td>${esc(t.symbol)}</td>
        <td>${esc(t.side)}</td>
        <td class="num">${t.qty}</td>
        <td class="num">${t.entry}</td>
        <td class="num">${t.exit ?? '—'}</td>
        <td class="num">${t.holdSeconds != null ? `${t.holdSeconds}s` : '—'}</td>
        <td class="num ${pnlClass(t.pnl)}">${fmtPnl(t.pnl)}</td>
        <td>${esc(t.reason || '—')}</td>
      </tr>`).join('');
    parts.push(`
      <h4 class="jr-h">Trades</h4>
      <div class="jr-table-wrap">
        <table class="jr-table">
          <thead><tr><th>#</th><th>Symbol</th><th>Side</th><th>Qty</th><th>Entry</th><th>Exit</th><th>Hold</th><th>P&amp;L</th><th>Reason</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>`);
  } else {
    parts.push('<p class="muted">No closed trades for this ET day yet.</p>');
  }

  // --- Thought process (grouped audit) ---
  if (j.thoughtProcess.length) {
    parts.push('<h4 class="jr-h">What happened, from the audit trail</h4>');
    for (const c of j.thoughtProcess) {
      const items = c.events.map((e) =>
        `<li><code>${esc(e.time)}</code> <span class="jr-type">${esc(e.type)}</span> ${esc(e.message)}</li>`).join('');
      parts.push(`<div class="jr-chapter"><div class="jr-chapter-h">${esc(c.phase)}</div><ul class="jr-events">${items}</ul></div>`);
    }
  }

  // --- Rule & guard events ---
  if (j.ruleEvents.length) {
    const items = j.ruleEvents.map((e) =>
      `<li><code>${esc(e.time)}</code> <span class="jr-type">${esc(e.type)}</span> ${esc(e.message)}</li>`).join('');
    parts.push(`<h4 class="jr-h">Rules and news guard</h4><ul class="jr-events jr-rules">${items}</ul>`);
  }

  return parts.join('\n');
}

export async function renderDailyJournal() {
  const host = $('#journal-panel');
  if (!host) return;
  host.innerHTML = '<p class="muted">Loading journal…</p>';
  try {
    const j = await api.journalToday();
    host.innerHTML = renderJournal(j);
  } catch (err) {
    host.innerHTML = '<p class="muted">Could not load the journal.</p>';
    console.error('[journal]', err);
  }
}

export function wireJournal() {
  const btn = $('#journal-refresh');
  if (btn) btn.addEventListener('click', () => { renderDailyJournal(); toast('Journal refreshed'); });
}
