// =============================================================================
//  clock.js (frontend) — the header clock: is the FUTURES session open, the time
//  in New York, and how long until the demo must be flat. The futures session
//  runs 6 PM to 5 PM ET, so it is often open when the stock market is not.
// =============================================================================
import { api, $ } from './api.js?v=4';

async function refresh() {
  try {
    const [clock, rules] = await Promise.all([api.clock(), api.rulesStatus()]);
    const s = rules.session;
    const badge = $('#clock-badge');
    badge.className = `clock-badge ${s.open ? 'sess-open' : 'sess-closed'}`;
    badge.title = s.open ? `Demo trades close by ${s.flattenAt} ET` : s.reason || '';
    $('.clock-session', badge).textContent = s.open ? 'Futures open' : 'Futures closed';
    const left = s.minutesToFlatten;
    $('.clock-time', badge).textContent = clock.eastern
      + (s.open && left != null && left >= 0 ? `, flat in ${Math.floor(left / 60)}h ${left % 60}m` : '');
  } catch { /* transient: keep the last paint */ }
}

/** Start the header clock (immediate paint, then poll). */
export function startClock() {
  refresh();
  setInterval(refresh, 30_000);
}
