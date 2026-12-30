// =============================================================================
//  macro.js — NASDAQ-affecting MACRO + NEWS context (KB 05 & 06).
//
//  >>> NO CROSS-ASSET OR MEGA-CAP FEED IS CONFIGURED. <<<
//  (NQ, MNQ, ES and MES prices come from the futures feed: services/freeFeed.js.)
//  Yahoo Finance was removed per explicit user directive ("stop using yahoo
//  completely"). It was the single real source for cross-asset quotes, mega-cap
//  % moves, and search headlines here. With it gone, those readings are now
//  reported as `source: 'UNAVAILABLE'` with null values — we fabricate nothing
//  and never present a made-up number as real.
//
//  What still works (does NOT depend on Yahoo):
//   - Economic calendar: the KB's recurring high-impact windows (CPI/PPI/NFP
//     08:30 ET, FOMC 14:00 ET, etc.) used to answer "any high-impact news in
//     the next 30 minutes?" for the confluence checklist.
//   - Real news/headlines come from the separate INGESTION layer (GDELT, Fed/
//     ECB/BoE/BoJ, BLS/BEA, SEC EDGAR, Finnhub/Marketaux/AlphaVantage, etc.),
//     NOT from this module.
//
//  To restore real cross-asset / mega-cap readings, wire a real quote feed
//  (e.g. Finnhub /quote for equities, FRED daily series for macro) and set
//  `source: 'REAL'` with real values.
// =============================================================================
import { nowEasternMinutes, getSession } from './marketClock.js';

const MEGA_CAPS = ['NVDA', 'MSFT', 'AAPL', 'AMZN', 'META', 'GOOGL', 'AVGO', 'TSLA'];

// Cross-asset entities we would track if a real feed were wired. Symbols kept
// for reference only — no live source is attached to them right now.
const CROSS_ASSET = [
  { key: 'VIX', symbol: '^VIX', label: 'VIX (volatility)', good: 'down' },
  { key: 'US10Y', symbol: '^TNX', label: '10Y Treasury yield', good: 'down' },
  { key: 'US5Y', symbol: '^FVX', label: '5Y yield (2Y proxy)', good: 'down' },
  { key: 'DXY', symbol: 'DX-Y.NYB', label: 'US Dollar Index', good: 'down' },
  { key: 'OIL', symbol: 'CL=F', label: 'Crude oil', good: 'neutral' },
  { key: 'GOLD', symbol: 'GC=F', label: 'Gold', good: 'neutral' },
];

const M = (h, m) => h * 60 + m;

// Recurring high-impact event windows (ET). This is an approximation of the KB
// calendar — real dates vary; FOMC/NFP only on specific days. Clearly labelled.
const RECURRING_EVENTS = [
  { at: M(8, 30), label: 'Pre-open data window (CPI/PPI/NFP/claims/PCE typically 08:30 ET)', impact: 'high' },
  { at: M(10, 0), label: 'Mid-morning data (ISM / consumer data ~10:00 ET)', impact: 'medium' },
  { at: M(14, 0), label: 'FOMC decision window (2:00 ET on Fed days)', impact: 'high' },
];

let cache = null;
let cacheAt = 0;
const TTL_MS = 1000 * 60 * 5;

// ---------------------------------------------------------------------------
//  NOTE: cross-asset quote fetch, mega-cap % change fetch, and search-headline
//  fetch all previously came from Yahoo Finance and have been REMOVED per user
//  directive. No replacement real feed is wired yet, so getMacroContext() below
//  reports these readings as UNAVAILABLE with null values rather than inventing
//  numbers. Real news still flows through the separate ingestion layer.
// ---------------------------------------------------------------------------
//  Econ-calendar helpers (used by the confluence checklist, check #6).
// ---------------------------------------------------------------------------
/** The next high-impact event today (ET), or null if none remain. */
export function nextHighImpactEvent(date = new Date()) {
  const mins = nowEasternMinutes(date);
  const upcoming = RECURRING_EVENTS
    .filter((e) => e.impact === 'high' && e.at >= mins)
    .sort((a, b) => a.at - b.at)[0];
  if (!upcoming) return null;
  return { ...upcoming, minutesAway: upcoming.at - mins };
}

/** Is a high-impact event within `within` minutes? (KB check: none in 30 min.) */
export function highImpactWithin(within = 30, date = new Date()) {
  const next = nextHighImpactEvent(date);
  return !!(next && next.minutesAway <= within);
}

// ---------------------------------------------------------------------------
//  Build the aggregate macro + mega-cap news snapshot.
// ---------------------------------------------------------------------------
export async function getMacroContext({ force = false, withHeadlines = true } = {}) {
  if (!force && cache && Date.now() - cacheAt < TTL_MS) return cache;

  // NO real market-data feed is configured (Yahoo removed per user directive).
  // Report every cross-asset / mega-cap reading as UNAVAILABLE with null values
  // — we do not invent prices or % moves. Consumers (decisionSupport, the Phase-2
  // interactionLearner) only act on source === 'REAL', so these are correctly
  // ignored until a real feed is wired.
  const crossAsset = CROSS_ASSET.map((c) => ({
    ...c, price: null, changePct: null, source: 'UNAVAILABLE',
  }));

  const megaCaps = MEGA_CAPS.map((s) => ({
    symbol: s,
    changePct: null,
    price: null,
    source: 'UNAVAILABLE',
    likelyMovesNq: false,
  }));

  // Headlines here previously came from Yahoo search (removed). Real headlines
  // come from the separate ingestion layer, so this module emits none.
  const headlines = [];

  // With no real readings there is no honest basis for a risk tilt or an average
  // mega-cap move, so both are reported as unknown rather than a fabricated 0.
  const riskTilt = 'unknown';
  const avgMove = null;
  const realCount = 0;
  const flagged = [];

  const session = getSession();
  const nextEvent = nextHighImpactEvent();

  const reasoning = 'There is no feed for cross-asset and mega-cap prices, so they are unavailable, not estimated. '
    + 'Risk tilt: UNKNOWN. '
    + (nextEvent
      ? `Next high-impact window: ${nextEvent.label} in ~${nextEvent.minutesAway} min (from the built-in recurring calendar).`
      : 'No further high-impact windows today (per the built-in recurring calendar).');

  cache = {
    riskTilt,
    avgMegaCapMovePct: avgMove,
    crossAsset,
    megaCaps,
    headlines,
    flaggedNqMovers: flagged.map((f) => f.symbol),
    calendar: {
      recurring: RECURRING_EVENTS,
      nextHighImpact: nextEvent,
      highImpactWithin30: highImpactWithin(30),
      note: 'Recurring windows approximate the KB calendar; exact release dates '
        + '(FOMC/NFP/CPI) vary — verify against an official economic calendar.',
    },
    session: { session: session.session, subPhase: session.subPhase },
    anyRealData: false,
    reasoning,
    computedAt: new Date().toISOString(),
  };
  cacheAt = Date.now();
  return cache;
}

export function lastMacro() {
  return cache;
}

// RECURRING_EVENTS is exported so the news-guard gate (services/newsGuard.js)
// can compute its no-trade window from the same APPROXIMATE calendar. These are
// recurring time-of-day windows, NOT real red-folder release dates.
export { MEGA_CAPS, RECURRING_EVENTS };
