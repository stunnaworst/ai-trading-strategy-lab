// =============================================================================
//  clock.js (frontend) — the header session-clock badge (B5).
//
//  Polls GET /api/market/clock every ~30s and paints a small badge showing the
//  current US market session in Eastern Time (CLOSED / PRE-MARKET / OPEN /
//  AFTER-HOURS), the ET wall-clock, and — during the regular session — a
//  countdown to the 4:45 PM ET prop-rule flatten deadline. Colour follows the
//  session so it reads at a glance. Pure vanilla, no build step.
// =============================================================================
import { api, $ } from './api.js';

// Map each session to a CSS state class + a short human label.
const SESSION_UI = {
  OPEN: ['sess-open', 'OPEN'],
  'PRE-MARKET': ['sess-pre', 'PRE-MARKET'],
  'AFTER-HOURS': ['sess-after', 'AFTER-HOURS'],
  CLOSED: ['sess-closed', 'CLOSED'],
};

function paint(c) {
  const badge = $('#clock-badge');
  if (!badge || !c) return;
  const [cls, label] = SESSION_UI[c.session] || ['sess-closed', c.session || '—'];
  badge.className = `clock-badge ${cls}`;

  const sub = c.subPhase ? ` · ${c.subPhase}` : '';
  $('.clock-session', badge).textContent = `${label}${sub}`;

  // ET time + flatten countdown (only meaningful while a position could be open).
  let time = c.eastern || '';
  if (c.minutesToFlatten != null && c.minutesToFlatten >= 0 && c.isOpen) {
    const h = Math.floor(c.minutesToFlatten / 60);
    const m = c.minutesToFlatten % 60;
    time += ` · flatten in ${h ? h + 'h' : ''}${m}m`;
  }
  $('.clock-time', badge).textContent = time;
  badge.title = c.note ? `${c.note} (flatten by ${c.flattenByET} ET)` : '';
}

async function refresh() {
  try { paint(await api.clock()); } catch { /* transient — keep last paint */ }
}

/** Start the header clock badge (immediate paint, then poll). */
export function startClock() {
  refresh();
  setInterval(refresh, 30_000);
}
