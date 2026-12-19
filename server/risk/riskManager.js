// =============================================================================
//  riskManager.js — REAL server-side risk controls, enforced even in demo.
//
//  Implements:
//   - 2% risk-per-trade position sizing from the ATR stop distance.
//   - ATR-based stop-loss & take-profit levels.
//   - A daily loss limit that HALTS demo trading when breached.
//   - A KILL SWITCH that cancels open demo orders and halts all agents.
//
//  These are enforced in the backend (not just the UI): openDemoPosition()
//  refuses to open when halted, and the sizing/stops are computed here.
//
//  Phase 2/3 integration points (alerts, real brokers) are left as clearly
//  marked TODO stubs — NOT implemented.
// =============================================================================
import { config } from '../config.js';
import { state, nextId, resetDailyRisk, persistPosition, persistRisk } from '../store/store.js';
import { audit } from '../store/audit.js';
import { notifyStub } from './alertsStub.js';
// propRiskBudget() derives the prop-rule-compliant per-trade risk from the ACTIVE
// account. Imported lazily-safe (only called at runtime) to avoid the ESM cycle
// with propRules.js (which imports closeDemoPosition from here).
import { propRiskBudget } from './propRules.js';

/** Current risk snapshot for the UI. */
export function riskState() {
  const r = state.risk;
  const dailyLossPct = ((r.equity - r.startOfDayEquity) / r.startOfDayEquity) * 100;
  return {
    equity: +r.equity.toFixed(2),
    startOfDayEquity: +r.startOfDayEquity.toFixed(2),
    realizedPnlToday: +r.realizedPnlToday.toFixed(2),
    dailyPnlPct: +dailyLossPct.toFixed(2),
    dailyLossLimitPct: config.risk.dailyLossLimitPct * 100,
    riskPerTradePct: config.risk.riskPerTradePct * 100,
    atrStopMultiple: config.risk.atrStopMultiple,
    atrTakeProfitMultiple: config.risk.atrTakeProfitMultiple,
    halted: r.halted,
    haltReason: r.haltReason,
    killSwitch: r.killSwitch,
    agentsEnabled: r.agentsEnabled,
  };
}

/**
 * Compute position size & stop/take-profit from ATR.
 * Risk amount = equity * riskPerTradePct. Stop distance = atrMult * ATR.
 * Quantity = riskAmount / stopDistance (rounded down, >=0).
 */
export function sizePosition({ entryPrice, atrValue, side = 'long', riskAmount: riskOverride = null }) {
  const r = config.risk;
  const equity = state.risk.equity;
  // Prop-aware risk when provided (riskOverride, from propRiskBudget().allowedRisk);
  // otherwise fall back to the flat % of equity.
  const riskAmount = (riskOverride != null && riskOverride > 0)
    ? riskOverride
    : equity * r.riskPerTradePct;
  const stopDistance = Math.max(atrValue * r.atrStopMultiple, entryPrice * 0.001);
  const qtyRaw = riskAmount / stopDistance;
  const qty = Math.max(0, +qtyRaw.toFixed(6));
  const stop = side === 'long' ? entryPrice - stopDistance : entryPrice + stopDistance;
  const tpDistance = atrValue * r.atrTakeProfitMultiple;
  const takeProfit = side === 'long' ? entryPrice + tpDistance : entryPrice - tpDistance;
  return {
    qty,
    riskAmount: +riskAmount.toFixed(2),
    riskBasis: (riskOverride != null && riskOverride > 0) ? 'PROP_RULES' : 'FLAT_PCT',
    stopDistance: +stopDistance.toFixed(4),
    stop: +stop.toFixed(4),
    takeProfit: +takeProfit.toFixed(4),
    notional: +(qty * entryPrice).toFixed(2),
  };
}

/** Guard: can we trade right now? */
export function canTrade() {
  if (state.risk.killSwitch) return { ok: false, reason: 'Kill switch engaged' };
  if (state.risk.halted) return { ok: false, reason: state.risk.haltReason || 'Trading halted' };
  if (!state.risk.agentsEnabled) return { ok: false, reason: 'Agents disabled' };
  return { ok: true };
}

/** Open a DEMO position (server-enforced). Returns {ok, position|error}. */
export function openDemoPosition({ deploymentId, symbol, entryPrice, atrValue, strategyName }) {
  const gate = canTrade();
  if (!gate.ok) {
    audit('order', `Blocked demo order for ${symbol}: ${gate.reason}`, { symbol }, 'risk');
    return { ok: false, error: gate.reason };
  }
  // PROP-AWARE SIZING: derive the per-trade risk from the ACTIVE prop account's
  // daily-loss limit + trailing-DD room (propRiskBudget). If a budget exists, the
  // trade risks exactly what prop rules permit right now; if the budget is
  // exhausted (daily/ trailing room ≤ 0) we refuse the trade with a clear reason.
  // When no account is active, budget is null and sizing falls back to flat %.
  let budget = null;
  try { budget = propRiskBudget(); } catch { budget = null; }
  if (budget && budget.allowedRisk <= 0) {
    const reason = `Prop risk budget exhausted — daily remaining $${budget.dailyRemaining.toFixed(0)}, `
      + `trailing room $${budget.trailingRoom == null ? '∞' : budget.trailingRoom.toFixed(0)}. No new risk allowed.`;
    audit('order', `Blocked demo order for ${symbol}: ${reason}`, { symbol, budget }, 'risk');
    return { ok: false, error: reason };
  }

  const sizing = sizePosition({
    entryPrice, atrValue, side: 'long',
    riskAmount: budget ? budget.allowedRisk : null,
  });
  if (sizing.qty <= 0) return { ok: false, error: 'Computed size is zero' };

  const position = {
    id: nextId('pos'),
    deploymentId,
    symbol,
    strategyName,
    side: 'long',
    qty: sizing.qty,
    entry: +entryPrice.toFixed(4),
    stop: sizing.stop,
    takeProfit: sizing.takeProfit,
    riskAmount: sizing.riskAmount,
    notional: sizing.notional,
    status: 'open',
    openedAt: new Date().toISOString(),
    pnl: 0,
    demo: true,
  };
  state.positions.push(position);
  persistPosition(position); // durable: survives restart
  audit('order', `DEMO BUY ${symbol} qty=${sizing.qty} @ ${position.entry} (stop ${sizing.stop}, TP ${sizing.takeProfit})`,
    { ...sizing, symbol }, 'risk');
  notifyStub('position_opened', position); // Phase 2/3 alert stub (no-op)
  return { ok: true, position };
}

/** Close a DEMO position at a given price; realize PnL & update risk state. */
export function closeDemoPosition(positionId, exitPrice, reason = 'manual') {
  const pos = state.positions.find((p) => p.id === positionId && p.status === 'open');
  if (!pos) return { ok: false, error: 'Position not found or already closed' };
  const pnl = (exitPrice - pos.entry) * pos.qty * (pos.side === 'long' ? 1 : -1);
  pos.status = 'closed';
  pos.exit = +exitPrice.toFixed(4);
  pos.pnl = +pnl.toFixed(2);
  pos.closedAt = new Date().toISOString();
  pos.closeReason = reason;

  state.risk.equity += pnl;
  state.risk.realizedPnlToday += pnl;
  persistPosition(pos);  // durable: closed state + realized PnL
  persistRisk();         // durable: updated equity
  audit('order', `DEMO CLOSE ${pos.symbol} @ ${pos.exit} PnL=${pos.pnl} (${reason})`,
    { positionId, pnl: pos.pnl, reason }, 'risk');
  notifyStub('position_closed', pos);

  enforceDailyLossLimit();
  return { ok: true, position: pos };
}

/** Halt demo trading if the daily loss limit is breached. */
export function enforceDailyLossLimit() {
  const r = state.risk;
  const dailyPct = (r.equity - r.startOfDayEquity) / r.startOfDayEquity;
  if (!r.halted && dailyPct <= -config.risk.dailyLossLimitPct) {
    r.halted = true;
    r.haltReason = 'daily-loss-limit';
    persistRisk(); // durable: halt survives restart
    audit('risk', `DAILY LOSS LIMIT HIT (${(dailyPct * 100).toFixed(2)}%). Demo trading HALTED.`,
      { dailyPct: +(dailyPct * 100).toFixed(2) }, 'risk');
    notifyStub('daily_loss_limit', { dailyPct });
    return true;
  }
  return false;
}

/** KILL SWITCH — cancel/close all open demo positions and halt all agents. */
export function killSwitch(actor = 'user') {
  const open = state.positions.filter((p) => p.status === 'open');
  for (const p of open) {
    p.status = 'closed';
    p.exit = p.entry; // flat close at entry (demo)
    p.pnl = 0;
    p.closedAt = new Date().toISOString();
    p.closeReason = 'kill-switch';
    persistPosition(p); // durable: each cancelled position
  }
  state.risk.killSwitch = true;
  state.risk.halted = true;
  state.risk.haltReason = 'kill-switch';
  state.risk.agentsEnabled = false;
  persistRisk(); // durable: kill-switch halt survives restart
  audit('kill', `KILL SWITCH engaged — ${open.length} open demo position(s) cancelled, all agents halted.`,
    { closed: open.length }, actor);
  notifyStub('kill_switch', { closed: open.length });
  return { ok: true, closed: open.length };
}

/** Re-arm after a kill switch / halt (demo convenience). */
export function resetRisk(actor = 'user') {
  state.risk.killSwitch = false;
  state.risk.halted = false;
  state.risk.haltReason = null;
  state.risk.agentsEnabled = true;
  resetDailyRisk();
  audit('risk', 'Risk controls reset / re-armed', {}, actor);
  return { ok: true };
}

/** Mark-to-market open positions against latest prices (for the UI). */
export function markToMarket(priceMap) {
  for (const p of state.positions) {
    if (p.status !== 'open') continue;
    const px = priceMap[p.symbol];
    if (px == null) continue;
    p.unrealizedPnl = +(((px - p.entry) * p.qty) * (p.side === 'long' ? 1 : -1)).toFixed(2);
    p.lastPrice = +px.toFixed(4);
  }
}
