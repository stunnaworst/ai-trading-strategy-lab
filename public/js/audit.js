// =============================================================================
//  audit.js (frontend) — Renders the append-only audit trail (newest first).
// =============================================================================
import { api, $, el, fmtTime } from './api.js?v=2';

export async function refreshAudit() {
  try {
    const { entries } = await api.audit(true, 300);
    const root = $('#audit');
    root.innerHTML = '';
    if (!entries.length) {
      root.append(el('p', { class: 'empty' }, 'No events yet.'));
      return;
    }
    for (const e of entries) {
      root.append(el('div', { class: 'audit-row' }, [
        el('span', { class: 'audit-ts' }, fmtTime(e.ts)),
        el('span', { class: `audit-type t-${e.type}` }, e.type),
        el('span', { class: 'audit-msg' }, e.message),
      ]));
    }
  } catch { /* ignore */ }
}

export function wireAudit() {
  $('#audit-refresh').addEventListener('click', refreshAudit);
}
