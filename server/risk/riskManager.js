// =============================================================================
//  riskManager.js — position sizing, open/close bookkeeping and the kill switch.
//
//  Everything here runs on the server, so the page cannot skip it. Sizes are
//  whole contracts, worked out from the stop distance and the contract's dollar
//  value per point:
//
//     loss per contract = (stop distance + slippage) x point value + fees
//     contracts         = floor(allowed risk / loss per contract)
//
//  Which rules apply (daily loss, drawdown, contract cap) comes from the active
//  account and lives in propRules.js. No real orders are ever sent.
// =============================================================================
import { config } from '../config.js';
import { state, nextId, persistPosition, persistRisk } from '../store/store.js';
import { getMeta } from '../store/db.js';
import { audit } from '../store/audit.js';
import { contractSpec, roundToTick } from '../services/contracts.js';
import { notifyStub } from './alertsStub.js';

/**
 * Trades that belong to the current practice account. Older ones (from before
 * the last restart of the balance) stay in the database but do not count.
 */
export function practicePositions() {
  const since = getMeta('practiceSince') || '';
  return state.positions.filter((p) => (p.openedAt || '') >= since);
}
export const openPositions = () => practicePositions().filter((p) => p.status === 'open');

/** Profit or loss in dollars at a given price, after the round-trip fees. */
export function pnlAt(pos, price) {
  const spec = contractSpec(pos.symbol);
  const move = (price - pos.entry) * pos.qty * (spec?.pointValue ?? 1) * (pos.side === 'long' ? 1 : -1);
  return move - pos.qty * (spec?.fee ?? 0);
}

/** Current risk snapshot for the UI. */
export function riskState() {
  const r = state.risk;
  const c = config.risk;
  return {
    equity: +r.equity.toFixed(2),
    startOfDayEquity: +r.startOfDayEquity.toFixed(2),
    realizedPnlToday: +r.realizedPnlToday.toFixed(2),
    atrStopMultiple: c.atrStopMultiple,
    atrTakeProfitMultiple: c.atrStopMultiple * c.rewardToRisk,
    halted: r.halted,
    haltReason: r.haltReason,
    killSwitch: r.killSwitch,
    agentsEnabled: r.agentsEnabled,
  };
}

/** Confluence tier -> share of the allowed risk (full 100%, half 50%, none 0). */
export const TIER_SIZE = { full: 1, half: 0.5, none: 0 };

/**
 * Size a trade in whole contracts. Pure: no state, so it is easy to check.
 *
 * @param {object} a
 * @param {string} a.symbol
 * @param {number} a.entryPrice
 * @param {number} a.atrValue      ATR in points on the run's timeframe
 * @param {number} a.allowedRisk   dollars this trade may lose
 * @param {'full'|'half'|'none'} a.tier
 * @param {number} a.maxContracts  contracts still allowed by the account's cap
 */
export function sizePosition({ symbol, entryPrice, atrValue, allowedRisk, tier = 'full', maxContracts = Infinity }) {
  const spec = contractSpec(symbol);
  if (!spec) throw new Error(`${symbol} is not tradeable here`);
  const c = config.risk;
  const { pointValue, tickSize, fee } = spec;

  const stopDistance = roundToTick(Math.max(atrValue * c.atrStopMultiple, entryPrice * c.minStopPct), tickSize, 'up');
  const slippage = c.slippageTicks * tickSize;
  const riskPerContract = (stopDistance + slippage) * pointValue + fee;
  const tierSize = TIER_SIZE[tier] ?? 0;
  const riskBudget = Math.max(0, allowedRisk * tierSize);

  const byRisk = Math.floor(riskBudget / riskPerContract + 1e-9);
  const qty = Math.max(0, Math.min(byRisk, maxContracts));
  const entry = roundToTick(entryPrice, tickSize);
  return {
    symbol, qty, entry, pointValue, tickSize, fee, stopDistance, slippage,
    targetDistance: roundToTick(stopDistance * c.rewardToRisk, tickSize, 'up'),
    stop: roundToTick(entry - stopDistance, tickSize),
    takeProfit: roundToTick(entry + stopDistance * c.rewardToRisk, tickSize, 'up'),
    riskPerContract: +riskPerContract.toFixed(2),
    riskBudget: +riskBudget.toFixed(2),
    riskAmount: +(qty * riskPerContract).toFixed(2),
    fees: +(qty * fee).toFixed(2),
    rewardAmount: +(qty * (roundToTick(stopDistance * c.rewardToRisk, tickSize, 'up') * pointValue - fee)).toFixed(2),
    notional: +(qty * entry * pointValue).toFixed(2),
    tier, tierSize,
    cappedBy: qty === 0 ? null : (qty < byRisk ? 'contract limit' : 'risk'),
    byRisk,
  };
}

/** Guard: can we trade right now? */
export function canTrade() {
  const r = state.risk;
  if (r.killSwitch) return { ok: false, reason: 'The kill switch is on.' };
  if (r.halted) return { ok: false, reason: `Trading is halted: ${haltText(r.haltReason)}` };
  if (!r.agentsEnabled) return { ok: false, reason: 'Agents are disabled.' };
  return { ok: true };
}

const HALT_TEXT = {
  'daily-loss-limit': 'daily loss limit reached. Resumes at 6:00 PM ET.',
  'two-loss-daily-stop': 'two losing trades today. Resumes at 6:00 PM ET.',
  'drawdown-fail': 'maximum drawdown reached, so this practice account has failed.',
  'kill-switch': 'the kill switch is on.',
};
export const haltText = (reason) => HALT_TEXT[reason] || reason || 'unknown reason';

/** Record a filled DEMO position. Called by demoTrading once a fill price exists. */
export function recordOpen({ order, fillPrice, barTime, delayed, source = 'cnbc' }) {
  const { sizing } = order;
  const position = {
    id: nextId('pos'),
    deploymentId: order.deploymentId,
    symbol: order.symbol,
    strategyName: order.strategyName,
    side: 'long',
    qty: sizing.qty,
    entry: fillPrice,
    // Same distances as approved, measured from the price actually filled.
    stop: roundToTick(fillPrice - sizing.stopDistance, sizing.tickSize),
    takeProfit: roundToTick(fillPrice + sizing.targetDistance, sizing.tickSize),
    riskAmount: sizing.riskAmount,
    notional: +(sizing.qty * fillPrice * sizing.pointValue).toFixed(2),
    status: 'open',
    openedAt: new Date().toISOString(),
    pnl: 0,
    unrealizedPnl: 0,
    lastPrice: fillPrice,
    fillBarT: barTime,
    dataSource: delayed ? `${source}-delayed` : source,
    demo: true,
  };
  position.unrealizedPnl = +pnlAt(position, fillPrice).toFixed(2); // starts at minus the fees
  state.positions.push(position);
  persistPosition(position);
  audit('order', `DEMO BUY ${position.qty} ${position.symbol} @ ${position.entry} (stop ${position.stop}, target ${position.takeProfit}, `
    + `risk $${sizing.riskAmount}${delayed ? ', delayed price' : ''})`, { positionId: position.id }, 'risk');
  notifyStub('position_opened', position);
  return position;
}

/** Close a DEMO position at a price and book the result. `at` = when it happened. */
export function closeDemoPosition(positionId, exitPrice, reason = 'manual', at = Date.now()) {
  const pos = state.positions.find((p) => p.id === positionId && p.status === 'open');
  if (!pos) return { ok: false, error: 'Position not found or already closed' };
  const pnl = +pnlAt(pos, exitPrice).toFixed(2);
  Object.assign(pos, {
    status: 'closed', exit: exitPrice, lastPrice: exitPrice, pnl, unrealizedPnl: 0,
    closedAt: new Date(at).toISOString(), closeReason: reason,
  });
  state.risk.equity = +(state.risk.equity + pnl).toFixed(2);
  state.risk.realizedPnlToday = +(state.risk.realizedPnlToday + pnl).toFixed(2);
  persistPosition(pos);
  persistRisk();
  audit('order', `DEMO SELL ${pos.qty} ${pos.symbol} @ ${exitPrice} P&L $${pnl} after fees (${reason})`, { positionId, pnl, reason }, 'risk');
  notifyStub('position_closed', pos);
  return { ok: true, position: pos };
}

/** Close every open position at its last received price. */
export function flattenAll(reason) {
  const open = openPositions();
  for (const p of open) closeDemoPosition(p.id, p.lastPrice ?? p.entry, reason);
  return open.length;
}

/** KILL SWITCH (admin only): close everything at the last price and stop. */
export function killSwitch(actor = 'admin') {
  const closed = flattenAll('kill-switch');
  Object.assign(state.risk, { killSwitch: true, agentsEnabled: false });
  // Keep a stronger halt (failed account, daily limit) underneath the switch.
  if (!state.risk.halted) Object.assign(state.risk, { halted: true, haltReason: 'kill-switch' });
  persistRisk();
  audit('kill', `KILL SWITCH on: ${closed} demo position(s) closed at the last price, new trades stopped.`, { closed }, actor);
  notifyStub('kill_switch', { closed });
  return { ok: true, closed };
}

/**
 * Re-arm after the kill switch. It clears ONLY the switch: a daily limit, the
 * two-loss stop or a failed account stays in force.
 */
export function rearm(actor = 'admin') {
  const r = state.risk;
  r.killSwitch = false;
  if (r.haltReason === 'kill-switch') Object.assign(r, { halted: false, haltReason: null });
  r.agentsEnabled = r.haltReason !== 'drawdown-fail';
  persistRisk();
  audit('risk', r.halted ? `Kill switch cleared. Still halted: ${haltText(r.haltReason)}` : 'Kill switch cleared; trading re-armed.', {}, actor);
  return { ok: true };
}
