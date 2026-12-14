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

  // Public, key-free data endpoint used in Phase 1 (NASDAQ-listed equities/ETFs).
  yahooBaseUrl: process.env.YAHOO_BASE_URL || 'https://query1.finance.yahoo.com',
  // NOTE: crypto (Binance) is intentionally NOT part of the Phase-1 universe.
  //       A Binance *testnet* path returns as a FUTURE Phase-2 PAPER mode.

  // Cache lifetime for fetched market data (ms). Keeps us from hammering sources.
  cacheTtlMs: 1000 * 60 * 30, // 30 minutes

  // Pipeline step pacing (ms). Short but perceptible so each AI step is visible.
  pipelineStepDelayMs: 650,

  // Risk controls (demo, enforced server-side).
  risk: {
    accountEquity: 100000,        // starting demo equity (USD)
    riskPerTradePct: 0.02,        // 2% risk per trade
    atrStopMultiple: 2.0,         // stop distance = 2 * ATR
    atrTakeProfitMultiple: 3.0,   // take-profit = 3 * ATR (1.5 R:R)
    dailyLossLimitPct: 0.05,      // halt demo trading at -5% daily
  },
};

// Universe of instruments offered in Phase 1 (real symbols).
// SCOPE: NASDAQ-listed instruments ONLY — all served by Yahoo Finance, no key.
// (Crypto was dropped in Phase 1; SPY was dropped because it lists on NYSE Arca,
//  not NASDAQ. The Nasdaq-100 ETF QQQ is the NASDAQ-listed ETF we keep instead.)
export const UNIVERSE = [
  { symbol: 'AAPL', label: 'Apple Inc. (NASDAQ)', kind: 'equity', source: 'yahoo' },
  { symbol: 'MSFT', label: 'Microsoft Corp. (NASDAQ)', kind: 'equity', source: 'yahoo' },
  { symbol: 'NVDA', label: 'NVIDIA Corp. (NASDAQ)', kind: 'equity', source: 'yahoo' },
  { symbol: 'GOOGL', label: 'Alphabet Inc. Class A (NASDAQ)', kind: 'equity', source: 'yahoo' },
  { symbol: 'AMZN', label: 'Amazon.com Inc. (NASDAQ)', kind: 'equity', source: 'yahoo' },
  { symbol: 'TSLA', label: 'Tesla Inc. (NASDAQ)', kind: 'equity', source: 'yahoo' },
  { symbol: 'META', label: 'Meta Platforms Inc. (NASDAQ)', kind: 'equity', source: 'yahoo' },
  { symbol: 'AMD', label: 'Advanced Micro Devices (NASDAQ)', kind: 'equity', source: 'yahoo' },
  { symbol: 'NFLX', label: 'Netflix Inc. (NASDAQ)', kind: 'equity', source: 'yahoo' },
  { symbol: 'QQQ', label: 'Invesco QQQ Trust — Nasdaq-100 ETF (NASDAQ)', kind: 'etf', source: 'yahoo' },
];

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
