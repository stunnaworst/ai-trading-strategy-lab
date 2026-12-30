// =============================================================================
//  contracts.js — the four contracts the demo may trade, and tick arithmetic.
//
//  pointValue = USD per 1.00 index point, tickSize = smallest price step. These
//  are published CME constants. A TradingView alert, if one is
//  connected, sends its own values and services/tradingview.js compares the two: if they differ, the
//  contract is blocked instead of being sized with the wrong multiplier.
// =============================================================================
import { UNIVERSE } from '../config.js';

export const TRADEABLE = UNIVERSE.filter((u) => u.tradeable);
export const TRADEABLE_SYMBOLS = TRADEABLE.map((u) => u.symbol);

/** Spec for a tradeable contract, or null for anything else. */
export function contractSpec(symbol) {
  return TRADEABLE.find((u) => u.symbol === String(symbol || '').toUpperCase()) || null;
}

/** Round a price to the contract's tick. mode: 'nearest' | 'up' | 'down'. */
export function roundToTick(price, tick, mode = 'nearest') {
  const n = price / tick;
  const r = mode === 'up' ? Math.ceil(n - 1e-9) : mode === 'down' ? Math.floor(n + 1e-9) : Math.round(n);
  return +(r * tick).toFixed(4);
}

/** Is a price an exact multiple of the tick? */
export const onTick = (price, tick) => Math.abs(price / tick - Math.round(price / tick)) < 1e-6;
