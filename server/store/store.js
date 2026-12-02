// =============================================================================
//  store.js — Central in-memory application state (single source of truth).
//  Phase 1 keeps everything in memory for simplicity and readability. A real
//  deployment would swap this for a database; the shape would stay the same.
// =============================================================================
import { config } from '../config.js';
import { audit } from './audit.js';

/**
 * The global app state. Intentionally a plain object so it is easy to inspect
 * and extend. Keep all mutations inside helper functions below.
 */
export const state = {
  // Latest completed pipeline run (set by the pipeline orchestrator).
  lastRun: null,

  // Deployed strategies (DEMO). Each requires explicit user approval.
  deployments: [], // { id, strategyId, strategyName, symbol, approvedAt, approvedBy, status }

  // Open & closed DEMO positions.
  positions: [], // { id, deploymentId, symbol, side, qty, entry, stop, takeProfit, status, pnl, ... }

  // Risk manager runtime state.
  risk: {
    equity: config.risk.accountEquity,
    startOfDayEquity: config.risk.accountEquity,
    realizedPnlToday: 0,
    halted: false,            // true when daily loss limit hit OR kill switch pulled
    haltReason: null,
    killSwitch: false,
    agentsEnabled: true,
  },

  // Monotonic id generator.
  _seq: 1,
};

export function nextId(prefix = 'id') {
  return `${prefix}_${state._seq++}`;
}

/** Reset the daily risk window (would be called on a schedule in production). */
export function resetDailyRisk() {
  state.risk.startOfDayEquity = state.risk.equity;
  state.risk.realizedPnlToday = 0;
  if (state.risk.haltReason === 'daily-loss-limit') {
    state.risk.halted = false;
    state.risk.haltReason = null;
  }
  audit('risk', 'Daily risk window reset', { equity: state.risk.equity });
}
