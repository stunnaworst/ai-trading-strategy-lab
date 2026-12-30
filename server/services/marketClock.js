// =============================================================================
//  marketClock.js — NASDAQ / US-equities market session clock (US Eastern).
//
//  Computes the current session and the KB's intraday sub-phases
//  (09_daily_weekly_routines.md) from the real wall-clock time, converted to
//  US Eastern via the Intl API (handles EST/EDT automatically — no tz libs).
//
//    Sessions:  CLOSED · PRE-MARKET (04:00-09:30) · OPEN (09:30-16:00)
//               · AFTER-HOURS (16:00-20:00)
//    Sub-phases (while OPEN): opening (09:30-10:30), late-morning (10:30-11:30),
//               midday (11:30-14:00), power-hour (14:00-16:00), MOC (~15:50+)
//
//  Weekends are CLOSED. A small (NON-exhaustive) US market holiday list is
//  included and clearly labelled as such.
// =============================================================================

// Minimal, NON-exhaustive US equity-market holiday list (YYYY-MM-DD, ET).
// Clearly not authoritative — enough to avoid obvious false "OPEN" on holidays.
const HOLIDAYS_2026_2027 = new Set([
  '2026-01-01', '2026-01-19', '2026-02-16', '2026-04-03', '2026-05-25',
  '2026-06-19', '2026-07-03', '2026-09-07', '2026-11-26', '2026-12-25',
  '2027-01-01', '2027-01-18', '2027-02-15', '2027-03-26', '2027-05-31',
  '2027-06-18', '2027-07-05', '2027-09-06', '2027-11-25', '2027-12-24',
]);

// Built once: creating a formatter is slow and this runs for many bars.
// America/New_York gives ET whatever the server's own time zone is.
const fmt = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit',
  hour12: false, weekday: 'short',
});

/** Get the wall-clock time in US Eastern as parts we can compute on. */
function easternParts(date = new Date()) {
  const parts = Object.fromEntries(fmt.formatToParts(date).map((p) => [p.type, p.value]));
  const hour = parts.hour === '24' ? 0 : Number(parts.hour);
  const minute = Number(parts.minute);
  const weekdayMap = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  return {
    isoDate: `${parts.year}-${parts.month}-${parts.day}`,
    hour,
    minute,
    minutesSinceMidnight: hour * 60 + minute,
    weekday: weekdayMap[parts.weekday],
    weekdayLabel: parts.weekday,
    clock: `${String(hour).padStart(2, '0')}:${parts.minute} ET`,
  };
}

const M = (h, m) => h * 60 + m; // helper: minutes-since-midnight

/**
 * Return the full session snapshot for `date` (defaults to now).
 */
export function getSession(date = new Date()) {
  const et = easternParts(date);
  const isWeekend = et.weekday === 0 || et.weekday === 6;
  const isHoliday = HOLIDAYS_2026_2027.has(et.isoDate);
  const mins = et.minutesSinceMidnight;

  let session = 'CLOSED';
  let subPhase = null;
  let note = '';

  if (isWeekend) {
    note = 'Weekend — market closed.';
  } else if (isHoliday) {
    note = 'US market holiday (per a non-exhaustive built-in list) — treated as closed.';
  } else if (mins >= M(4, 0) && mins < M(9, 30)) {
    session = 'PRE-MARKET';
    subPhase = 'pre-market';
    note = 'Pre-market (04:00-09:30 ET). Build the plan: calendar, overnight futures, levels, gap scan.';
  } else if (mins >= M(9, 30) && mins < M(16, 0)) {
    session = 'OPEN';
    if (mins < M(10, 30)) { subPhase = 'opening'; note = 'Opening 09:30-10:30 ET: let the opening range form; watch $ADD/$TICK for trend vs range.'; }
    else if (mins < M(11, 30)) { subPhase = 'late-morning'; note = 'Late morning 10:30-11:30 ET: trends often continue or first reversal sets up.'; }
    else if (mins < M(14, 0)) { subPhase = 'midday'; note = 'Midday 11:30-14:00 ET: lower volume, choppier — reduce activity (KB).'; }
    else if (mins < M(15, 50)) { subPhase = 'power-hour'; note = 'Afternoon / power hour 14:00-16:00 ET: FOMC 14:00 on Fed days; re-check regime.'; }
    else { subPhase = 'MOC'; note = 'MOC window (~15:50 ET): market-on-close imbalances publish; pinning toward big strikes.'; }
  } else if (mins >= M(16, 0) && mins < M(20, 0)) {
    session = 'AFTER-HOURS';
    subPhase = 'after-hours';
    note = 'After-hours (16:00-20:00 ET). Earnings reactions; thin liquidity.';
  } else {
    note = 'Overnight — regular + extended sessions closed.';
  }

  const isActive = session === 'OPEN' || session === 'PRE-MARKET';

  return {
    session,
    subPhase,
    note,
    isActive,          // watch loop runs fast only when active
    isOpen: session === 'OPEN',
    isWeekend,
    isHoliday,
    eastern: et.clock,
    isoDateET: et.isoDate,
    weekday: et.weekdayLabel,
    // The Tradeify flatten-by deadline (16:45 ET) — surfaced for the prop section.
    flattenByET: '16:45',
    minutesToFlatten: isWeekend || isHoliday ? null : Math.max(0, M(16, 45) - mins),
    computedAt: new Date().toISOString(),
    holidayListNote: 'Holiday list is built-in and NON-exhaustive; verify against the official exchange calendar.',
  };
}

/** Minutes (ET) since midnight — exported for the econ-calendar window checks. */
export function nowEasternMinutes(date = new Date()) {
  return easternParts(date).minutesSinceMidnight;
}

export function easternClock(date = new Date()) {
  return easternParts(date).clock;
}

/**
 * ET calendar date ("YYYY-MM-DD") for any moment — exported so the news guard
 * can tell whether a feed event falls on TODAY's US-Eastern trading day before
 * folding it into today's no-trade window.
 */
export function easternIsoDate(date = new Date()) {
  return easternParts(date).isoDate;
}

// =============================================================================
//  FUTURES SESSION — CME equity-index futures trade 6:00 PM to 5:00 PM ET. A
//  prop firm's "trading day" is that session, so Sunday evening belongs to
//  Monday, and losses, limits and the balance snapshot all roll at 6:00 PM ET.
// =============================================================================
const SESSION_START = M(18, 0);

// CME equity-index futures: days with no session, and days that halt at 1:00 PM ET
// and reopen at 6:00 PM ET (most US holidays, plus the short days around
// Thanksgiving and Christmas). From the CME holiday calendar; check cmegroup.com.
const FUTURES_CLOSED = new Set([
  '2026-01-01', '2026-04-03', '2026-12-25', '2027-01-01', '2027-03-26', '2027-12-24',
]);
const EARLY_CLOSE = new Set([
  '2026-01-19', '2026-02-16', '2026-05-25', '2026-06-19', '2026-07-03', '2026-09-07', '2026-11-26', '2026-11-27', '2026-12-24',
  '2027-01-18', '2027-02-15', '2027-05-31', '2027-06-18', '2027-07-05', '2027-09-06', '2027-11-25', '2027-11-26',
]);
const EARLY_FLATTEN = '12:59';

/** The trading day (YYYY-MM-DD) a moment belongs to; the day starts 6 PM ET. */
export function tradingDayKey(date = new Date()) {
  const et = easternParts(date);
  const d = new Date(`${et.isoDate}T12:00:00Z`); // noon UTC: safe for date arithmetic
  if (et.minutesSinceMidnight >= SESSION_START) d.setUTCDate(d.getUTCDate() + 1);
  while (d.getUTCDay() === 0 || d.getUTCDay() === 6) d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

/**
 * May a futures position be opened or held right now?
 * @param {Date} date
 * @param {string} flattenBy  the account's own flatten time, "HH:MM" ET
 */
export function futuresSession(date = new Date(), flattenBy = '16:45') {
  const et = easternParts(date);
  const tradingDay = tradingDayKey(date);
  const mins = et.minutesSinceMidnight;
  const early = EARLY_CLOSE.has(tradingDay);
  const flattenAt = early && EARLY_FLATTEN < flattenBy ? EARLY_FLATTEN : flattenBy;
  const [h, m] = flattenAt.split(':').map(Number);
  const deadline = M(h, m);

  let reason = null;
  const evening = mins >= SESSION_START;
  const weekend = et.weekday === 6 || (et.weekday === 0 && !evening) || (et.weekday === 5 && evening);
  if (weekend) reason = 'Futures are closed for the weekend. They reopen Sunday 6:00 PM ET.';
  else if (FUTURES_CLOSED.has(tradingDay)) reason = 'Exchange holiday: futures are closed today.';
  else if (!evening && mins >= deadline) reason = `Past the ${flattenAt} ET flatten time. The next session opens at 6:00 PM ET.`;

  return {
    open: !reason,
    reason,
    tradingDay,
    flattenAt,
    earlyClose: early,
    minutesIntoSession: (mins - SESSION_START + 1440) % 1440, // 0 = 6:00 PM ET
    minutesToFlatten: reason ? 0 : (evening ? 1440 - mins + deadline : deadline - mins),
  };
}
