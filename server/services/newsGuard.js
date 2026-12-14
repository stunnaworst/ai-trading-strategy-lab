// =============================================================================
//  newsGuard.js — the "red-folder" NO-TRADE window gate (market-data-news-guard
//  skill, Step 1). This is a HARD gate: when it blocks, NO new demo entry is
//  opened, whatever the rest of the analysis says, and open demo positions must
//  be flat inside the window.
//
//  WHAT THIS IS (and is NOT):
//   - It computes, for "now" (US Eastern), whether we are inside a high-impact
//     news no-trade window for the AMERICAN session, using the window math from
//     the skill:
//         window_start = earlier of (session open, first red event) − buffer
//         window_end   = last red event + minutesAfterNews
//   - FAIL CLOSED: if the calendar can't be read, it blocks (config NEWS_GUARD
//     .failClosed). Missing data never means it's safe.
//
//   - It is NOT a real Forex Factory red-folder feed. Phase 1 has no keyed
//     economic-calendar API, so the "red events" are the APPROXIMATE recurring
//     windows in macro.js (RECURRING_EVENTS, e.g. the typical 08:30 ET data drop
//     and the 14:00 ET FOMC window). Every result is labelled ILLUSTRATIVE /
//     APPROXIMATE so it is never mistaken for a real calendar. Only the American
//     (ET) session is evaluated in Phase 1; the Asian session is declared in the
//     config but not yet wired into a clock (deferred).
// =============================================================================
import { NEWS_GUARD } from '../config.js';
import { RECURRING_EVENTS } from './macro.js';
import { getSession, nowEasternMinutes } from './marketClock.js';
import { audit } from '../store/audit.js';

// Honesty label attached to every output + audit line so the approximate basis
// is never hidden.
export const CALENDAR_BASIS =
  'ILLUSTRATIVE/APPROXIMATE — derived from built-in recurring windows, NOT a real '
  + 'Forex Factory red-folder feed. Verify against an official economic calendar.';

const AMERICAN_OPEN_MIN = 9 * 60 + 30; // 09:30 ET (US cash open, drives NQ)

/** Format minutes-since-ET-midnight as "HH:MM ET" (handles negative/overflow). */
function fmtET(mins) {
  const m = ((Math.round(mins) % 1440) + 1440) % 1440;
  const h = Math.floor(m / 60);
  const mm = m % 60;
  return `${String(h).padStart(2, '0')}:${String(mm).padStart(2, '0')} ET`;
}

/**
 * Compute the American-session no-trade window from the approximate recurring
 * high-impact ("red") events. Returns null if no red events are available (the
 * caller then fails closed).
 */
function computeAmericanWindow() {
  // Treat the recurring HIGH-impact windows as this session's red (USD) events.
  const red = (RECURRING_EVENTS || [])
    .filter((e) => e && e.impact === 'high' && Number.isFinite(e.at))
    .sort((a, b) => a.at - b.at);
  if (!red.length) return null; // no calendar data -> caller fails closed

  const firstEvent = red[0].at;
  const lastEvent = red[red.length - 1].at;
  // window_start = earlier of (session open, first red event) − flatten buffer
  const windowStart = Math.min(AMERICAN_OPEN_MIN, firstEvent) - NEWS_GUARD.flattenBufferMinutes;
  // window_end = last red event + minutesAfterNews
  const windowEnd = lastEvent + NEWS_GUARD.minutesAfterNews;
  return { windowStart, windowEnd, firstEvent, lastEvent, red };
}

/**
 * Evaluate the news guard for a given moment (default now). PURE: no audit side
 * effects, so it is safe to call from the gate display, the deploy path, the
 * watch loop and the Step-6 decision output.
 *
 * @returns {{
 *   market:string, basis:string, calendarAvailable:boolean, failClosed:boolean,
 *   sessionToday:boolean, inWindow:boolean, blockNewEntries:boolean,
 *   flattenRequired:boolean, tradeAllowed:'YES'|'NO', window:object|null,
 *   events:object[], reason:string, asianNote:string, computedAt:string
 * }}
 */
export function evaluateNewsGuard(date = new Date()) {
  const session = getSession(date);
  const nowMin = nowEasternMinutes(date);
  const base = {
    market: 'American (USD)',
    basis: CALENDAR_BASIS,
    failClosed: !!NEWS_GUARD.failClosed,
    asianNote: 'Asian session (JPY/CNY) declared in NEWS_GUARD config but NOT evaluated in Phase 1 (no Asian clock / calendar feed).',
    computedAt: new Date().toISOString(),
  };

  // --- Fail closed: no calendar data -> block (per NEWS_GUARD.failClosed) ----
  let win;
  try {
    win = computeAmericanWindow();
  } catch {
    win = null;
  }
  if (!win) {
    const blocked = !!NEWS_GUARD.failClosed;
    return {
      ...base,
      calendarAvailable: false,
      sessionToday: !session.isWeekend && !session.isHoliday,
      inWindow: blocked,
      blockNewEntries: blocked,
      flattenRequired: blocked,
      tradeAllowed: blocked ? 'NO' : 'YES',
      window: null,
      events: [],
      reason: blocked
        ? 'Econ-calendar data unavailable — FAIL CLOSED: blocking new demo entries and requiring flat.'
        : 'Econ-calendar data unavailable and fail-closed is OFF — guard not blocking (not recommended).',
    };
  }

  // --- No American session today (weekend / holiday) -> no window applies ----
  const sessionToday = !session.isWeekend && !session.isHoliday;
  const events = win.red.map((e) => ({ at: fmtET(e.at), label: e.label, impact: e.impact }));
  const window = {
    startET: fmtET(win.windowStart),
    endET: fmtET(win.windowEnd),
    startMin: win.windowStart,
    endMin: win.windowEnd,
    firstEventET: fmtET(win.firstEvent),
    lastEventET: fmtET(win.lastEvent),
  };

  if (!sessionToday) {
    return {
      ...base,
      calendarAvailable: true,
      sessionToday: false,
      inWindow: false,
      blockNewEntries: false,
      flattenRequired: false,
      tradeAllowed: 'YES',
      window,
      events,
      reason: `No American session today (${session.isWeekend ? 'weekend' : 'US holiday'}) — no red-folder window applies. (${CALENDAR_BASIS})`,
    };
  }

  // --- Inside the window? ----------------------------------------------------
  const inWindow = nowMin >= win.windowStart && nowMin <= win.windowEnd;
  const reason = inWindow
    ? `Inside the news no-trade window ${window.startET}–${window.endET} `
      + `(red events: ${events.map((e) => `${e.label} @ ${e.at}`).join('; ')}). `
      + `No new demo entries; open positions must be flat. Basis: ${CALENDAR_BASIS}`
    : `Outside the news window (next/last window ${window.startET}–${window.endET}). `
      + `Basis: ${CALENDAR_BASIS}`;

  return {
    ...base,
    calendarAvailable: true,
    sessionToday: true,
    inWindow,
    blockNewEntries: inWindow,
    flattenRequired: inWindow,
    tradeAllowed: inWindow ? 'NO' : 'YES',
    window,
    events,
    reason,
  };
}

/**
 * Short one-line status string for the Step-6 decision output / UI, e.g.
 *   "American BLOCKED 08:25 ET–15:00 ET (ILLUSTRATIVE) | Asian not evaluated"
 */
export function newsGuardStatusLine(ng = evaluateNewsGuard()) {
  const american = ng.blockNewEntries
    ? `American BLOCKED ${ng.window ? `${ng.window.startET}–${ng.window.endET}` : '(fail-closed)'}`
    : `American clear${ng.window ? ` (window ${ng.window.startET}–${ng.window.endET})` : ''}`;
  return `${american} [${ng.calendarAvailable ? 'ILLUSTRATIVE' : 'NO CALENDAR — fail-closed'}] | Asian not evaluated (Phase 1)`;
}

/**
 * Audit a news-guard WINDOW TRANSITION (opened/closed). Called by the watch loop
 * only when the block state actually changes, so the audit log records every
 * window without being spammed on every poll. Returns the line written.
 */
export function auditNewsGuardTransition(ng, opened) {
  const line = opened
    ? `NEWS-GUARD WINDOW OPENED: ${ng.reason}`
    : `NEWS-GUARD WINDOW CLOSED: trading may resume (other gates permitting). ${ng.window ? `Window was ${ng.window.startET}–${ng.window.endET}.` : ''} Basis: ${CALENDAR_BASIS}`;
  audit('news-guard', line, {
    opened,
    blockNewEntries: ng.blockNewEntries,
    window: ng.window,
    events: ng.events,
    source: ng.basis,
  }, 'news-guard');
  return line;
}
