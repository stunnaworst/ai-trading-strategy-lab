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

  // NOTE: Yahoo Finance (the former key-free price endpoint) was REMOVED per
  //       user directive ("stop using yahoo completely"). No real price feed is
  //       wired right now — price bars are SYNTHETIC-only until one is added.
  // NOTE: crypto (Binance) is intentionally NOT part of the Phase-1 universe.
  //       A Binance *testnet* path returns as a FUTURE Phase-2 PAPER mode.

  // Cache lifetime for fetched market data (ms). Keeps us from hammering sources.
  cacheTtlMs: 1000 * 60 * 30, // 30 minutes

  // Pipeline step pacing (ms). Short but perceptible so each AI step is visible.
  pipelineStepDelayMs: 650,

  // Risk controls (demo, enforced server-side).
  risk: {
    accountEquity: 100000,        // starting demo equity (USD)
    riskPerTradePct: 0.02,        // 2% risk per trade (FALLBACK only — used when no
                                  // prop account is active; prop sizing overrides it)
    // Prop-aware sizing: when a prop/demo account is active, per-trade risk is
    // derived from that account's daily loss limit rather than a flat % of equity.
    // Target per-trade risk = dailyLossLimit × propRiskFraction, then capped by the
    // REMAINING daily-loss budget and the REMAINING trailing-drawdown room. 0.33 =
    // risk ~1/3 of the daily budget per trade (≈3 full stop-outs before the day ends).
    propRiskFraction: 0.33,
    atrStopMultiple: 2.0,         // stop distance = 2 * ATR
    atrTakeProfitMultiple: 3.0,   // take-profit = 3 * ATR (1.5 R:R)
    dailyLossLimitPct: 0.05,      // halt demo trading at -5% daily

    // --- Anti-HFT / frequency guards (owner-specified) ----------------------
    // These are ENFORCED server-side on the DEMO book (not just reporting):
    //  • minHoldSeconds — every demo trade must stay open at least this long
    //    before a DISCRETIONARY exit (stop-loss / take-profit) is allowed to
    //    close it. A trade that touches its stop/TP sooner is held until it
    //    reaches this age, then the exit is evaluated on the next tick.
    //    Compliance / safety flattens (flatten-by-deadline, same-trading-day
    //    rule, news-guard, and the HARD trailing-drawdown breach) OVERRIDE this
    //    minimum — a minimum hold must never trap the account past a hard breach.
    //  • tradeCooldownSeconds — minimum time between demo ENTRIES. A new entry
    //    is blocked until this many seconds have passed since the most recent
    //    entry, so the system cannot fire off trades in rapid succession
    //    (avoids high-frequency trading). Both are adjustable here.
    minHoldSeconds: 11,           // each trade must be open >= 11s before a stop/TP exit
    tradeCooldownSeconds: 60,     // >= 60s cooldown between entries (anti-HFT)

    // --- Two-loss daily stop (owner-specified) ------------------------------
    //  • maxLossesPerDay — if this many trades close as LOSSES in the same ET
    //    trading day, entries are halted for the REST of that day (a SOFT stop,
    //    like the daily-loss-limit: the account is NOT failed, and entries
    //    resume at the next session, 6:00 PM ET). A losing trade = a closed demo
    //    position with pnl < 0 whose closedAt falls in the current ET trading
    //    day. Set to 0 to disable. Counts REAL closed demo trades only.
    maxLossesPerDay: 2,           // stop trading for the day after 2 losing trades
  },

  // Phase 2 — cross-input interaction LEARNING (observation layer).
  // The watch loop records REAL observed co-moves between related instruments
  // into interaction_observations (one row per seeded edge per trading day, and
  // ONLY when BOTH instruments have a REAL reading that cycle — never synthetic).
  // The learner aggregates these and reports a MEASURED agreement-rate vs the
  // hand-seeded prior — but stays WARMING_UP (emits no learned number) until a
  // pair has observations on at least `minObservationDays` distinct trading days.
  // Distinct DAYS (not cycles) are the sample unit, so intraday autocorrelation
  // does not inflate the sample size.
  learning: {
    enabled: true,
    minObservationDays: 10,   // distinct trading days before a pair graduates from WARMING_UP
    recordEpsilonPct: 0.05,   // ignore moves smaller than this (|%|) — no directional signal
    maxObservationsScan: 5000 // cap rows scanned when aggregating (keeps the read bounded)
  },
};

// Universe of instruments offered in Phase 1.
// SCOPE: CME index futures (shifted here from NASDAQ equities per user directive —
// the lab now targets the prop-firm / CME-futures edge, traded on a Tradeify eval
// via a Tradovate connection). We list the four CME index families plus their
// micro contracts.
//
// HONESTY NOTE: NO real price feed is wired. Yahoo was removed completely per user
// directive and no futures feed has been connected yet, so every bar returned for
// these symbols is deterministic SYNTHETIC data (source:'none', dataSource:
// 'synthetic') — never real market prices. The planned real feed is Tradovate
// (free Level-1 CME data on a Tradeify account); the adapter will be built only
// after the user signs up for an eval and provides credentials securely.
//
// Contract spec fields (pointValue = USD per 1.00 index point; tickSize = minimum
// price increment) are FACTUAL CME contract constants, not market data — they let
// later risk sizing convert ticks/points to dollars honestly.
export const UNIVERSE = [
  { symbol: 'NQ',  label: 'E-mini Nasdaq-100 (CME)',        kind: 'future', micro: false, pointValue: 20,   tickSize: 0.25, source: 'none' },
  { symbol: 'MNQ', label: 'Micro E-mini Nasdaq-100 (CME)',  kind: 'future', micro: true,  pointValue: 2,    tickSize: 0.25, source: 'none' },
  { symbol: 'ES',  label: 'E-mini S&P 500 (CME)',           kind: 'future', micro: false, pointValue: 50,   tickSize: 0.25, source: 'none' },
  { symbol: 'MES', label: 'Micro E-mini S&P 500 (CME)',     kind: 'future', micro: true,  pointValue: 5,    tickSize: 0.25, source: 'none' },
  { symbol: 'YM',  label: 'E-mini Dow (CME)',               kind: 'future', micro: false, pointValue: 5,    tickSize: 1.0,  source: 'none' },
  { symbol: 'MYM', label: 'Micro E-mini Dow (CME)',         kind: 'future', micro: true,  pointValue: 0.5,  tickSize: 1.0,  source: 'none' },
  { symbol: 'RTY', label: 'E-mini Russell 2000 (CME)',      kind: 'future', micro: false, pointValue: 50,   tickSize: 0.1,  source: 'none' },
  { symbol: 'M2K', label: 'Micro E-mini Russell 2000 (CME)', kind: 'future', micro: true, pointValue: 5,    tickSize: 0.1,  source: 'none' },
];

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
  // payloads 30 days for backtest provenance.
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
