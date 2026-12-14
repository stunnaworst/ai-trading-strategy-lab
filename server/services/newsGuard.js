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
//   - FAIL CLOSED: if the calendar can't be read, it stays protective (it falls
//     back to the illustrative recurring windows, and if even those are empty it
//     blocks per config NEWS_GUARD.failClosed). Missing data never means safe.
//
//  CALENDAR SOURCE (two tiers, always labelled):
//   - REAL  — Forex Factory's weekly calendar (services/forexFactoryCalendar.js),
//     High-impact ("red folder") events for the covered currencies (USD/CAD).
//     The fetch is async and refreshed out of band by refreshNewsCalendar();
//     evaluateNewsGuard() itself stays SYNCHRONOUS (its callers — the gate
//     display, the deploy path and the watch loop — are synchronous) and reads
//     the most recent refreshed snapshot.
//   - ILLUSTRATIVE/APPROXIMATE — when the Forex Factory feed is unavailable, the
//     guard falls back to the APPROXIMATE recurring windows in macro.js
//     (RECURRING_EVENTS, e.g. the typical 08:30 ET data drop and 14:00 ET FOMC),
//     clearly labelled so it is never mistaken for a real feed, and still fails
//     closed (keeps a conservative protective window rather than opening up).
//
//  Only the American (ET) session is evaluated in Phase 1; the Asian session is
//  declared in config but not yet wired into a clock (deferred).
// =============================================================================
import { NEWS_GUARD } from '../config.js';
import { RECURRING_EVENTS } from './macro.js';
import { getSession, nowEasternMinutes, easternIsoDate } from './marketClock.js';
import { getHighImpactEvents } from './forexFactoryCalendar.js';
import { audit } from '../store/audit.js';

// Honesty labels attached to every output + audit line so the basis is explicit.
export const CALENDAR_BASIS =
  'ILLUSTRATIVE/APPROXIMATE — derived from built-in recurring windows, NOT a real '
  + 'Forex Factory red-folder feed. Verify against an official economic calendar.';
export const CALENDAR_BASIS_REAL =
  'REAL — Forex Factory weekly economic calendar (High-impact / red-folder events '
  + 'for the covered currencies). Third-party aggregator, not an exchange feed.';

const AMERICAN_OPEN_MIN = 9 * 60 + 30; // 09:30 ET (US cash open, drives NQ)

// ---------------------------------------------------------------------------
//  REAL feed snapshot. Populated asynchronously by refreshNewsCalendar(); read
//  synchronously by evaluateNewsGuard(). Null means "no REAL feed right now" →
//  the guard falls back to the illustrative calendar.
// ---------------------------------------------------------------------------
let ffCache = null;          // { isoDateET, events:[{at,label,impact,currency}], fetchedAt } | null
let ffLastRefresh = 0;       // ms timestamp of the last refresh attempt
const FF_REFRESH_TTL_MS = 1000 * 60 * 45; // refresh the REAL feed at most this often

/**
 * Refresh the REAL (Forex Factory) red-folder snapshot for TODAY's ET session.
 * Async + TTL-gated, so it is cheap to call on every watch-loop tick and once at
 * startup. On any failure it clears the REAL cache so the guard falls back to the
 * illustrative calendar (fail closed). Never throws.
 *
 * @param {{force?:boolean}} [opts] force=true bypasses the TTL (for tests).
 * @returns the snapshot object, or null when no REAL feed is available.
 */
export async function refreshNewsCalendar({ force = false } = {}) {
  const now = Date.now();
  if (!force && ffCache && now - ffLastRefresh < FF_REFRESH_TTL_MS) return ffCache;
  ffLastRefresh = now;
  try {
    // High-impact events for the currencies that gate the American session.
    const high = await getHighImpactEvents(NEWS_GUARD.americanCurrencies, { force });
    if (high === null) {
      ffCache = null; // feed unavailable → fall back to illustrative
      return null;
    }
    // Keep only events that fall on TODAY's US-Eastern trading day and convert
    // each to minutes-since-ET-midnight (the unit the window math uses).
    const todayIso = easternIsoDate(new Date());
    const events = [];
    for (const ev of high) {
      const d = new Date(ev.timeUtc);
      if (Number.isNaN(d.getTime())) continue;
      if (easternIsoDate(d) !== todayIso) continue;
      events.push({
        at: nowEasternMinutes(d),
        label: `${ev.currency} ${ev.title}`,
        impact: 'high',
        currency: ev.currency,
      });
    }
    events.sort((a, b) => a.at - b.at);
    ffCache = { isoDateET: todayIso, events, fetchedAt: new Date().toISOString() };
    return ffCache;
  } catch {
    ffCache = null; // any error → fall back to illustrative (fail closed)
    return null;
  }
}

/** The REAL snapshot IFF it is for the current ET day (else null — avoids a
 *  stale cache bleeding into the next session if the process runs past midnight
 *  between refreshes). */
function cachedFFForToday() {
  if (!ffCache) return null;
  if (ffCache.isoDateET !== easternIsoDate(new Date())) return null;
  return ffCache;
}

/**
 * Resolve the red (high-impact) events the window is built from, preferring the
 * REAL Forex Factory snapshot and falling back to the illustrative recurring
 * windows. `available` distinguishes "we have a usable calendar" (REAL — even
 * with zero events today, or illustrative with events) from "nothing usable"
 * (illustrative came back empty → hard fail-closed).
 */
function resolveRedEvents() {
  const ff = cachedFFForToday();
  if (ff) {
    // REAL feed for today's ET session. Zero High-impact events is a VALID
    // answer ("genuinely no red folder today"), so it still counts as available.
    return { events: ff.events, source: CALENDAR_BASIS_REAL, real: true, available: true };
  }
  // Fallback: ILLUSTRATIVE recurring windows. Fail CLOSED — keep a conservative
  // protective window rather than opening up when the REAL feed is unavailable.
  const red = (RECURRING_EVENTS || [])
    .filter((e) => e && e.impact === 'high' && Number.isFinite(e.at))
    .map((e) => ({ at: e.at, label: e.label, impact: 'high' }))
    .sort((a, b) => a.at - b.at);
  return { events: red, source: CALENDAR_BASIS, real: false, available: red.length > 0 };
}

/** Format minutes-since-ET-midnight as "HH:MM ET" (handles negative/overflow). */
function fmtET(mins) {
  const m = ((Math.round(mins) % 1440) + 1440) % 1440;
  const h = Math.floor(m / 60);
  const mm = m % 60;
  return `${String(h).padStart(2, '0')}:${String(mm).padStart(2, '0')} ET`;
}

/**
 * Compute the American-session no-trade window from a sorted list of red events
 * (each with `.at` = minutes-since-ET-midnight). Returns null if there are none.
 */
function computeWindow(events) {
  if (!events.length) return null;
  const firstEvent = events[0].at;
  const lastEvent = events[events.length - 1].at;
  // window_start = earlier of (session open, first red event) − flatten buffer
  const windowStart = Math.min(AMERICAN_OPEN_MIN, firstEvent) - NEWS_GUARD.flattenBufferMinutes;
  // window_end = last red event + minutesAfterNews
  const windowEnd = lastEvent + NEWS_GUARD.minutesAfterNews;
  return { windowStart, windowEnd, firstEvent, lastEvent };
}

/** Shape a computed window into the public result object (or null). */
function fmtWindow(win) {
  if (!win) return null;
  return {
    startET: fmtET(win.windowStart),
    endET: fmtET(win.windowEnd),
    startMin: win.windowStart,
    endMin: win.windowEnd,
    firstEventET: fmtET(win.firstEvent),
    lastEventET: fmtET(win.lastEvent),
  };
}

/**
 * Evaluate the news guard for a given moment (default now). PURE + SYNCHRONOUS:
 * no audit side effects and no network, so it is safe to call from the gate
 * display, the deploy path, the watch loop and the Step-6 decision output. The
 * REAL feed is kept fresh out of band by refreshNewsCalendar().
 *
 * @returns {{
 *   market:string, basis:string, calendarSource:string, calendarIsReal:boolean,
 *   calendarAvailable:boolean, failClosed:boolean, sessionToday:boolean,
 *   inWindow:boolean, blockNewEntries:boolean, flattenRequired:boolean,
 *   tradeAllowed:'YES'|'NO', window:object|null, events:object[], reason:string,
 *   asianNote:string, computedAt:string
 * }}
 */
export function evaluateNewsGuard(date = new Date()) {
  const session = getSession(date);
  const nowMin = nowEasternMinutes(date);
  const resolved = resolveRedEvents();
  const base = {
    market: 'American (USD/CAD)',
    basis: resolved.source, // honesty label — REAL or ILLUSTRATIVE
    calendarSource: resolved.real ? 'REAL (Forex Factory)' : 'ILLUSTRATIVE/APPROXIMATE',
    calendarIsReal: resolved.real,
    failClosed: !!NEWS_GUARD.failClosed,
    asianNote: 'Asian session (JPY/CNY) declared in NEWS_GUARD config but NOT evaluated in Phase 1 (no Asian clock / calendar feed).',
    computedAt: new Date().toISOString(),
  };

  // --- Fail closed: no usable calendar at all (REAL feed down AND illustrative
  //     empty) -> block per NEWS_GUARD.failClosed. ----------------------------
  if (!resolved.available) {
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
        ? 'Econ-calendar data unavailable (no Forex Factory feed, no illustrative events) — FAIL CLOSED: blocking new demo entries and requiring flat.'
        : 'Econ-calendar data unavailable and fail-closed is OFF — guard not blocking (not recommended).',
    };
  }

  const sessionToday = !session.isWeekend && !session.isHoliday;
  const events = resolved.events.map((e) => ({ at: fmtET(e.at), label: e.label, impact: e.impact }));

  let win = null;
  try { win = computeWindow(resolved.events); } catch { win = null; }

  // --- No American session today (weekend / holiday) -> no window applies ----
  if (!sessionToday) {
    return {
      ...base,
      calendarAvailable: true,
      sessionToday: false,
      inWindow: false,
      blockNewEntries: false,
      flattenRequired: false,
      tradeAllowed: 'YES',
      window: fmtWindow(win),
      events,
      reason: `No American session today (${session.isWeekend ? 'weekend' : 'US holiday'}) — no red-folder window applies. (${resolved.source})`,
    };
  }

  // --- Calendar available but NO red events today (only the REAL feed can say
  //     this truthfully) -> no window, trading allowed. ----------------------
  if (!win) {
    return {
      ...base,
      calendarAvailable: true,
      sessionToday: true,
      inWindow: false,
      blockNewEntries: false,
      flattenRequired: false,
      tradeAllowed: 'YES',
      window: null,
      events,
      reason: `No high-impact (${NEWS_GUARD.americanCurrencies.join('/')}) red-folder events for today's ET session — no no-trade window applies. (${resolved.source})`,
    };
  }

  // --- Inside the window? ----------------------------------------------------
  const window = fmtWindow(win);
  const inWindow = nowMin >= win.windowStart && nowMin <= win.windowEnd;
  const reason = inWindow
    ? `Inside the news no-trade window ${window.startET}–${window.endET} `
      + `(red events: ${events.map((e) => `${e.label} @ ${e.at}`).join('; ')}). `
      + `No new demo entries; open positions must be flat. Basis: ${resolved.source}`
    : `Outside the news window (next/last window ${window.startET}–${window.endET}). `
      + `Basis: ${resolved.source}`;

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
 *   "American BLOCKED 08:25 ET–15:00 ET [REAL (Forex Factory)] | Asian not evaluated"
 */
export function newsGuardStatusLine(ng = evaluateNewsGuard()) {
  const american = ng.blockNewEntries
    ? `American BLOCKED ${ng.window ? `${ng.window.startET}–${ng.window.endET}` : '(fail-closed)'}`
    : `American clear${ng.window ? ` (window ${ng.window.startET}–${ng.window.endET})` : ''}`;
  const src = ng.calendarAvailable
    ? (ng.calendarIsReal ? 'REAL (Forex Factory)' : 'ILLUSTRATIVE')
    : 'NO CALENDAR — fail-closed';
  return `${american} [${src}] | Asian not evaluated (Phase 1)`;
}

/**
 * Audit a news-guard WINDOW TRANSITION (opened/closed). Called by the watch loop
 * only when the block state actually changes, so the audit log records every
 * window without being spammed on every poll. Returns the line written.
 */
export function auditNewsGuardTransition(ng, opened) {
  const line = opened
    ? `NEWS-GUARD WINDOW OPENED: ${ng.reason}`
    : `NEWS-GUARD WINDOW CLOSED: trading may resume (other gates permitting). ${ng.window ? `Window was ${ng.window.startET}–${ng.window.endET}.` : ''} Basis: ${ng.basis}`;
  audit('news-guard', line, {
    opened,
    blockNewEntries: ng.blockNewEntries,
    calendarSource: ng.calendarSource,
    window: ng.window,
    events: ng.events,
    source: ng.basis,
  }, 'news-guard');
  return line;
}
