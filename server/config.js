// =============================================================================
//  config.js — Centralized configuration.
//  All values are read from process.env with safe Phase-1 defaults so the app
//  runs with ZERO setup. No secrets are required in Phase 1.
// =============================================================================
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const ROOT = path.resolve(__dirname, '..');
export const PUBLIC_DIR = path.join(ROOT, 'public');
export const DATA_DIR = path.join(__dirname, 'data');
export const CACHE_DIR = path.join(DATA_DIR, 'cache');
export const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');

export const config = {
  port: Number(process.env.PORT) || 4178,
  host: process.env.HOST || '127.0.0.1',
  env: process.env.NODE_ENV || 'production',

  // Pipeline step pacing (ms). Short but perceptible so each AI step is visible.
  pipelineStepDelayMs: 650,

  // Risk controls (demo, enforced server-side in risk/).
  risk: {
    accountEquity: 100000,        // practice balance = the 100K challenge size
    // Per-trade risk = daily loss limit x propRiskFraction, then capped by what is
    // left of the daily limit and of the drawdown room. 0.33 is about three full
    // stop-outs per day at most (the two-loss stop below ends the day sooner).
    propRiskFraction: 0.33,
    // ... and never more than this share of the room left above the drawdown floor,
    // so sizes shrink as the account gets closer to failing.
    drawdownRiskFraction: 0.25,
    // Accounts whose firm has no daily limit still get one from the lab.
    labDailyLossPct: 0.025,       // 2.5% of account size
    atrStopMultiple: 2.0,         // stop distance = 2 x ATR
    rewardToRisk: 1.5,            // take-profit distance = 1.5 x stop distance
    minStopPct: 0.0005,           // stop never tighter than 0.05% of price (noise floor)
    slippageTicks: 1,             // assumed slippage on entries and stop exits
    maxRunAgeMs: 30 * 60_000,     // approve within 30 minutes of the run it came from

    tradeCooldownSeconds: 60,     // at least 60s between entries (anti-HFT)

    // --- Two-loss daily stop (owner-specified) ------------------------------
    //  • maxLossesPerDay — if this many trades close as LOSSES in the same ET
    //    trading day, entries are halted for the REST of that day (a SOFT stop,
    //    like the daily-loss-limit: the account is NOT failed, and entries
    //    resume at the next session, 6:00 PM ET). A losing trade = a closed demo
    //    position with pnl < 0 whose closedAt falls in the current ET trading
    //    day. Set to 0 to disable. Counts REAL closed demo trades only.
    maxLossesPerDay: 2,           // stop trading for the day after 2 losing trades
  },

  // How related instruments moved together. The watch loop records at most one
  // real observation per pair per trading day; a pair reports a measured rate only
  // after `minObservationDays` distinct days.
  learning: {
    enabled: true,
    minObservationDays: 10,   // distinct trading days before a pair graduates from WARMING_UP
    recordEpsilonPct: 0.05,   // ignore moves smaller than this (|%|) — no directional signal
    maxObservationsScan: 5000 // cap rows scanned when aggregating (keeps the read bounded)
  },
};

// Contracts the lab knows about. Only the four marked `tradeable` can be picked,
// analysed or traded on the demo (owner's choice: NQ, MNQ, ES, MES). The others
// stay as context for the relationship graph.
//
// PRICES are real 1-minute NQ and ES futures bars from a free public feed
// (services/freeFeed.js). MNQ uses the NQ bars and MES the ES bars: same index,
// same tick. With no feed there are no prices, and nothing is invented.
//
// fee = USD per contract for the whole trade (in and out), commissions and
// exchange fees together, as listed at help.tradeify.co (checked 30 Dec 2026).
// pointValue (USD per 1.00 index point) and tickSize are CME contract constants,
// cross-checked against the values TradingView sends before any order is sized.
export const UNIVERSE = [
  { symbol: 'NQ',  label: 'E-mini Nasdaq-100 (CME)',        kind: 'future', micro: false, pointValue: 20,   tickSize: 0.25, fee: 5.76, tradeable: true },
  { symbol: 'MNQ', label: 'Micro E-mini Nasdaq-100 (CME)',  kind: 'future', micro: true,  pointValue: 2,    tickSize: 0.25, fee: 1.82, tradeable: true },
  { symbol: 'ES',  label: 'E-mini S&P 500 (CME)',           kind: 'future', micro: false, pointValue: 50,   tickSize: 0.25, fee: 5.76, tradeable: true },
  { symbol: 'MES', label: 'Micro E-mini S&P 500 (CME)',     kind: 'future', micro: true,  pointValue: 5,    tickSize: 0.25, fee: 1.82, tradeable: true },
  { symbol: 'YM',  label: 'E-mini Dow (CME)',               kind: 'future', micro: false, pointValue: 5,    tickSize: 1.0,  tradeable: false },
  { symbol: 'MYM', label: 'Micro E-mini Dow (CME)',         kind: 'future', micro: true,  pointValue: 0.5,  tickSize: 1.0,  tradeable: false },
  { symbol: 'RTY', label: 'E-mini Russell 2000 (CME)',      kind: 'future', micro: false, pointValue: 50,   tickSize: 0.1,  tradeable: false },
  { symbol: 'M2K', label: 'Micro E-mini Russell 2000 (CME)', kind: 'future', micro: true, pointValue: 5,    tickSize: 0.1,  tradeable: false },
];

// TRADINGVIEW — how old a price may be before the lab stops trusting it.
export const TRADINGVIEW = {
  timeframes: { '1m': 1, '5m': 5, '15m': 15 }, // minutes per bar offered in the UI
  defaultTimeframe: '5m',
  minBars: 75,             // a run needs this many bars (SMA50 plus a 20-bar lookback)
  messageStaleMs: 180_000, // no message for 3 minutes = feed stale, entries blocked
  liveLagMs: 90_000,       // newest bar older than this = labelled DELAYED (still usable)
  maxLagMs: 20 * 60_000,   // newest bar older than this = stale
  retentionMs: 30 * 24 * 60 * 60_000,
};

// FREE FEED — the price source that needs no account and no paid plan: the
// public 1-minute futures bars behind CNBC's own charts. It is unofficial, so it
// can change or stop; when it does, entries stop too.
export const FREE_FEED = {
  enabled: process.env.FREE_FEED_ENABLED !== '0',
  roots: [
    { root: 'NQ', code: '@ND.1', symbols: ['NQ', 'MNQ'] },
    { root: 'ES', code: '@SP.1', symbols: ['ES', 'MES'] },
  ],
  pollSecond: 15,                 // once a minute, 15 seconds after the minute ends
  timeoutMs: 10_000,
  backfillMs: 5 * 24 * 3600_000,  // history asked for on a first start
  maxLagMs: 5 * 60_000,           // newest bar older than this = stale
};

// AGENT — who approves demo trades and what a setup must show first.
export const AGENT = {
  symbols: ['MNQ', 'MES'],        // checked in this order; the micros keep sizes precise
  timeframe: '5m',
  minConsensus: 66,               // agent vote needed, in percent
  minChecks: 3,                   // of the 7-point checklist
  noEntryBeforeFlattenMin: 15,    // no new trades this close to the daily close
  pauseAfterLossMs: 30 * 60_000,
};

// Program-wide PRIMARY FOCUS instrument — the one we actually TRADE and keep at the
// center of the cross-input watchlist, research scaffold and scanner. Per user
// directive we trade the Nasdaq-100 complex (MNQ or NQ); MNQ (the micro) is the
// default primary. Must be a symbol in UNIVERSE.
export const PRIMARY_FOCUS = 'MNQ';

// Symbols that must ALWAYS be monitored ALONGSIDE the primary focus and never
// rotate out of the watchlist. Per user directive: we trade MNQ/NQ while using the
// S&P complex (ES, MES) and the full-size NQ as supporting context to make the best
// decision. "Other helpful indicator" names (VIX, mega-caps, etc.) are added
// dynamically by the relationship graph as drivers/peers — these are the fixed
// co-instruments that are never dropped.
export const ALWAYS_MONITORED = ['NQ', 'ES', 'MES'];

// =============================================================================
//  NEWS_GUARD — the "red-folder" no-trade window config (market-data-news-guard
//  skill, Step 1). EDITABLE. The server-side gate in services/newsGuard.js reads
//  these values to decide when NEW demo entries are blocked and when open demo
//  positions must be flattened around high-impact news.
//
//  HONESTY NOTE: Phase 1 has NO real Forex Factory red-folder feed and no keyed
//  economic-calendar API. The gate derives its windows from the APPROXIMATE
//  recurring event times in services/macro.js (RECURRING_EVENTS), so every
//  output is clearly labelled ILLUSTRATIVE/APPROXIMATE — it must never be read
//  as a real red-folder calendar. Only the American (ET) session is evaluated in
//  Phase 1; the Asian-session fields below are declared for completeness but are
//  NOT yet wired into a clock (deferred — see README / skill Step 1).
// =============================================================================
// =============================================================================
//  INGESTION — Layer 1 "market-news-ingestion" engine config (Phase A).
//  Selectable cadence for the in-process poller (server/services/ingestionEngine.js).
//  The engine runs ALONGSIDE the watch loop with its OWN timer; it never uses a
//  platform scheduled task (those are hourly-minimum), so the sub-minute /
//  always-on cadence is possible here.
//
//  cadence: 'always-on' (~60s) | '15m' | '30m' | '45m' | '60m' | '120m'.
//  Default is CONSERVATIVE (30m) to be polite to free sources and the shared IP.
//  Override via env INGESTION_CADENCE.
// =============================================================================
export const INGESTION = {
  // Master switch — the engine can be disabled entirely via INGESTION_ENABLED=0.
  enabled: process.env.INGESTION_ENABLED !== '0',

  // Selectable cadence key (see CADENCE_MS map for the actual interval).
  cadence: process.env.INGESTION_CADENCE || '30m',

  // Map cadence key → interval in ms. 'always-on' is the shortest the SKILL
  // targets (~60s); never faster, to respect free-tier limits.
  cadenceMs: {
    'always-on': 60_000,
    '15m': 15 * 60_000,
    '30m': 30 * 60_000,
    '45m': 45 * 60_000,
    '60m': 60 * 60_000,
    '120m': 120 * 60_000,
  },

  // Per-request network timeout for every adapter (ms).
  fetchTimeoutMs: 10_000,

  // Browser-like UA used by adapters that reject bare fetch UAs.
  userAgent: 'Mozilla/5.0 (compatible; AITradingLab/1.0; +demo)',

  // SEC EDGAR REQUIRES a descriptive User-Agent containing a contact email.
  // (Per the SEC fair-access policy; using a bare UA returns HTTP 403.)
  secUserAgent: 'AI Trading Strategy Lab (zmorris462@gmail.com)',

  // Heartbeat: downstream must treat the feed as DOWN if the latest heartbeat
  // is older than this (SKILL: 5 minutes). Fail closed.
  heartbeatStaleMs: 5 * 60_000,

  // A source is "down" after this many consecutive failed cycles.
  downAfterFailures: 3,

  // Retention windows (SKILL): drop normalized items older than 24h; keep raw
  // payloads 30 days for provenance.
  itemMaxAgeMs: 24 * 60 * 60_000,
  rawRetentionMs: 30 * 24 * 60 * 60_000,

  // Near-duplicate headline threshold + window (SKILL: >0.85 within 2h).
  dedupeSimilarity: 0.85,
  dedupeWindowMs: 2 * 60 * 60_000,

  // Free-tier daily quotas for keyed sources (enforced by a simple per-day
  // counter so they can't blow the quota once keys arrive).
  quotas: {
    marketaux: 100,     // 100 req/day
    alphavantage: 25,   // 25 req/day
    // Finnhub is per-minute (60/min) not per-day; FRED is generous — no daily cap here.
  },

  // Env var names for keyed sources. Absent key => adapter stays ADAPTER_PENDING.
  keyEnv: {
    finnhub: 'FINNHUB_API_KEY',
    marketaux: 'MARKETAUX_API_KEY',
    alphavantage: 'ALPHAVANTAGE_API_KEY',
    fred: 'FRED_API_KEY',
  },
};

export const NEWS_GUARD = {
  // Currencies whose HIGH-impact events block the American session. USD drives
  // the NY cash open (and NQ); CAD is included because Canadian high-impact
  // releases (e.g. BoC, Canadian CPI/jobs) land in the same NY morning window
  // and move USD/North-American risk. These are matched against the REAL Forex
  // Factory feed when it is available (see forexFactoryCalendar.js / newsGuard.js).
  americanCurrencies: ['USD', 'CAD'],
  // Currencies whose HIGH-impact events would block the Asian session.
  // (Declared only in Phase 1; add 'AUD','NZD' to also cover the Sydney session.)
  asianCurrencies: ['JPY', 'CNY'],
  // Session opens (real IANA time zones so daylight saving is handled — never
  // hard-code UTC offsets). American open drives NQ; Asian open = Tokyo.
  americanOpen: { tz: 'America/New_York', time: '09:30' },
  asianOpen: { tz: 'Asia/Tokyo', time: '09:00' },
  // Stay out until this many minutes AFTER the last red event in the session.
  minutesAfterNews: 60,
  // Be flat this many minutes BEFORE the window starts (pre-release buffer).
  flattenBufferMinutes: 5,
  // FAIL CLOSED: if the calendar can't be read (or sources disagree), block.
  // Missing data never means it's safe to trade.
  failClosed: true,
};
