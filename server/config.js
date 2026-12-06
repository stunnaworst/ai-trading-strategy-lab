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
