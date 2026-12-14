// =============================================================================
//  macro.js — NASDAQ-affecting MACRO + NEWS context (KB 05 & 06).
//
//  Three jobs, all clearly labelled REAL vs ILLUSTRATIVE:
//   1. Cross-asset context: VIX, 10Y yield, DXY, oil, gold — pulled from Yahoo
//      Finance's public chart API where possible (REAL), else ILLUSTRATIVE.
//   2. Mega-cap leadership watch: the names that drive the Nasdaq-100 (NVDA,
//      MSFT, AAPL, AMZN, META, GOOGL, AVGO, TSLA) — % move + a flag when a move
//      is big enough to likely move NQ.
//   3. Economic calendar: the KB's recurring high-impact windows (CPI/PPI/NFP
//      08:30 ET, FOMC 14:00 ET, etc.) used to answer "any high-impact news in
//      the next 30 minutes?" for the confluence checklist.
//
//  Real headlines are best-effort from Yahoo's public search endpoint; if that
//  is unavailable we fall back to a clearly-labelled ILLUSTRATIVE curated set.
// =============================================================================
import { config } from '../config.js';
import { nowEasternMinutes, getSession } from './marketClock.js';

const MEGA_CAPS = ['NVDA', 'MSFT', 'AAPL', 'AMZN', 'META', 'GOOGL', 'AVGO', 'TSLA'];

// Cross-asset proxies (Yahoo symbols). 2Y has no clean Yahoo index; ^FVX (5Y)
// is used as a short-rate proxy and labelled as such.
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
//  Low-level: fetch last price + % change for a symbol from Yahoo chart API.
// ---------------------------------------------------------------------------
async function fetchChange(symbol) {
  const url = `${config.yahooBaseUrl}/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1d&range=5d`;
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 8000);
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; AITradingLab/1.0)' },
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = await res.json();
    const r = json?.chart?.result?.[0];
    const closes = (r?.indicators?.quote?.[0]?.close || []).filter((x) => x != null);
    if (closes.length < 2) throw new Error('too few points');
    const last = closes[closes.length - 1];
    const prev = closes[closes.length - 2];
    return { symbol, price: +last.toFixed(2), changePct: +(((last - prev) / prev) * 100).toFixed(2), real: true };
  } catch {
    return null;
  } finally {
    clearTimeout(t);
  }
}

// ---------------------------------------------------------------------------
//  Best-effort REAL headlines from Yahoo's public search endpoint.
// ---------------------------------------------------------------------------
async function fetchHeadlines(symbol, max = 2) {
  const url = `${config.yahooBaseUrl.replace('query1', 'query2')}/v1/finance/search`
    + `?q=${encodeURIComponent(symbol)}&newsCount=${max}&quotesCount=0`;
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 7000);
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; AITradingLab/1.0)' },
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = await res.json();
    const items = (json?.news || []).slice(0, max).map((n) => ({
      title: n.title, publisher: n.publisher, ts: n.providerPublishTime,
    })).filter((n) => n.title);
    return items.length ? items : null;
  } catch {
    return null;
  } finally {
    clearTimeout(t);
  }
}

// Clearly-ILLUSTRATIVE fallback headlines (used only when the live feed fails).
const ILLUSTRATIVE = {
  NVDA: 'NVIDIA data-center demand seen driving next leg for AI names',
  MSFT: 'Microsoft cloud growth underpins mega-cap leadership',
  AAPL: 'Apple services strength offsets hardware concerns',
  AMZN: 'Amazon retail + AWS margins in focus for Nasdaq leaders',
  META: 'Meta ad rebound and AI capex narrative continue',
  GOOGL: 'Alphabet search + cloud resilience supports the index',
  AVGO: 'Broadcom AI networking backlog remains a semis tailwind',
  TSLA: 'Tesla deliveries and margins swing high-beta sentiment',
};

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

  // Fetch cross-asset + mega-cap moves in parallel (best-effort).
  const [crossSettled, capSettled] = await Promise.all([
    Promise.all(CROSS_ASSET.map((c) => fetchChange(c.symbol))),
    Promise.all(MEGA_CAPS.map((s) => fetchChange(s))),
  ]);

  const crossAsset = CROSS_ASSET.map((c, i) => {
    const d = crossSettled[i];
    return d
      ? { ...c, price: d.price, changePct: d.changePct, source: 'REAL' }
      : { ...c, price: null, changePct: null, source: 'ILLUSTRATIVE' };
  });

  // Mega-cap leadership: flag names moving enough to likely move NQ (>|1.5%|).
  let headlines = [];
  if (withHeadlines) {
    const hs = await Promise.all(MEGA_CAPS.map((s) => fetchHeadlines(s, 1)));
    headlines = MEGA_CAPS.map((s, i) => {
      const live = hs[i];
      return live
        ? { symbol: s, title: live[0].title, publisher: live[0].publisher, source: 'REAL' }
        : { symbol: s, title: ILLUSTRATIVE[s], publisher: 'curated', source: 'ILLUSTRATIVE' };
    });
  }

  const megaCaps = MEGA_CAPS.map((s, i) => {
    const d = capSettled[i];
    const changePct = d ? d.changePct : null;
    const movesNq = changePct != null && Math.abs(changePct) >= 1.5;
    return {
      symbol: s,
      changePct,
      price: d ? d.price : null,
      source: d ? 'REAL' : 'ILLUSTRATIVE',
      likelyMovesNq: movesNq,
    };
  });

  // Aggregate NASDAQ read: average mega-cap move + a risk tilt from VIX/yields.
  const moves = megaCaps.map((m) => m.changePct).filter((x) => x != null);
  const avgMove = moves.length ? moves.reduce((a, b) => a + b, 0) / moves.length : 0;
  const vix = crossAsset.find((c) => c.key === 'VIX');
  const y10 = crossAsset.find((c) => c.key === 'US10Y');
  let riskTilt = 'neutral';
  if (avgMove > 0.4 && (!vix || (vix.changePct ?? 0) <= 0)) riskTilt = 'risk-on';
  else if (avgMove < -0.4 || (vix && (vix.changePct ?? 0) > 5)) riskTilt = 'risk-off';

  const realCount = megaCaps.filter((m) => m.source === 'REAL').length;
  const flagged = megaCaps.filter((m) => m.likelyMovesNq);

  const session = getSession();
  const nextEvent = nextHighImpactEvent();

  const reasoning = `Aggregate mega-cap move ${avgMove >= 0 ? '+' : ''}${avgMove.toFixed(2)}% `
    + `(${realCount}/${MEGA_CAPS.length} REAL). Risk tilt: ${riskTilt.toUpperCase()}. `
    + (flagged.length ? `NQ-movers flagged: ${flagged.map((f) => f.symbol).join(', ')}. ` : 'No single mega-cap flagged as an NQ-mover. ')
    + (nextEvent ? `Next high-impact window: ${nextEvent.label} in ~${nextEvent.minutesAway} min.` : 'No further high-impact windows today (per the built-in recurring calendar).');

  cache = {
    riskTilt,
    avgMegaCapMovePct: +avgMove.toFixed(2),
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
    anyRealData: realCount > 0 || crossAsset.some((c) => c.source === 'REAL'),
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
