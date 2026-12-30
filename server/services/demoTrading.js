// =============================================================================
//  demoTrading.js — DEMO orders filled on real futures prices.
//
//  Life of a trade:
//   1. The agent (autopilot.js) or the admin approves a strategy. Every check runs and a PENDING order is made.
//   2. It fills at the close of the first 1-minute bar received AFTER approval,
//      plus one tick of slippage. It never uses a price from before the approval.
//   3. Each later bar is checked against the stop and target. If one bar touches
//      both, the STOP is assumed to have come first. If price gaps past the stop,
//      the exit is the worse, gapped price.
//   4. The rules in propRules.js run after every bar and can close it earlier.
//
//  Long only for now. Commissions and exchange fees are included (config.js).
// =============================================================================
import { config } from '../config.js';
import { state, nextId, persistDeployment, persistPosition } from '../store/store.js';
import { audit } from '../store/audit.js';
import { roundToTick } from './contracts.js';
import { closeDemoPosition, recordOpen, openPositions, pnlAt, canTrade, sizePosition } from '../risk/riskManager.js';
import { preTradeCheck, riskBudget, ruleConfig, contractRoom, enforceRealtime, enforceFlatten, rollSession, resetPractice } from '../risk/propRules.js';
import { evaluateNewsGuard } from './newsGuard.js';
import { feedStatus, lastBar, activeSource } from './tradingview.js';
import { futuresSession, tradingDayKey } from './marketClock.js';
import { getOHLCV } from './dataService.js';
import { atr } from './indicators.js';
import { STRATEGIES } from './strategies.js';
import { getActiveAccount, activateAccount } from './accounts.js';

const PENDING_TTL_MS = 5 * 60_000; // an order that cannot fill within 5 minutes is cancelled
let pending = [];
export const listPending = () => pending.map((o) => ({
  id: o.deploymentId, symbol: o.symbol, strategyName: o.strategyName, qty: o.sizing.qty, approvedAt: o.approvedAt,
}));

// A restart forgets pending orders, so mark their records cancelled.
for (const d of state.deployments) {
  if (d.status === 'pending') { d.status = 'cancelled'; persistDeployment(d); }
}

/**
 * Everything the Approval Gate shows, worked out fresh from the newest bars.
 * `blocks` lists every reason the trade cannot go ahead (empty = allowed).
 */
export async function buildTicket(strategyId, { runId = null, now = Date.now() } = {}) {
  // Use the run the reviewer is looking at, not whichever finished last.
  const run = runId ? state.recentRuns.find((r) => r.runId === runId) : state.lastRun;
  const strat = run?.strategies.find((s) => s.id === strategyId);
  if (!strat) return null;
  const { symbol, timeframe } = run;
  rollSession(new Date(now));
  const blocks = [];
  const add = (cond, msg) => { if (cond) blocks.push(msg); };

  const feed = feedStatus(symbol, now);
  add(!feed.usable, `Price feed: ${feed.note}`);
  const engine = canTrade();
  add(!engine.ok, engine.reason);
  const news = evaluateNewsGuard(new Date(now));
  add(news.blockNewEntries, `News window${news.window ? ` ${news.window.startET} to ${news.window.endET}` : ''}: no new trades. Calendar: ${news.calendarSource}.`);
  const rules = preTradeCheck({ side: 'long', symbol, now: new Date(now) });
  for (const b of rules.blocks) add(!blocks.includes(b), b);
  add(pending.length > 0, 'An approved order is still waiting to fill.');
  add(now - Date.parse(run.finishedAt) > config.risk.maxRunAgeMs, 'This analysis is over 30 minutes old. Run it again.');

  // Re-check the signal and the stop distance on the newest finished bars.
  const { bars } = await getOHLCV(symbol, timeframe);
  const long = bars.length > 0 && STRATEGIES[strategyId].signals(bars, strat.params).at(-1) === 1;
  add(!long, 'This strategy is not signalling a long right now.');
  const atrValue = bars.length ? atr(bars, 14).at(-1) : null;
  const tier = strat.confluence?.tier || 'none';
  add(tier === 'none', `Confluence is ${strat.confluence?.score ?? 0}/7, below the 3 needed to trade.`);

  const budget = riskBudget();
  const price = lastBar(symbol)?.close;
  let sizing = null;
  if (price && atrValue) {
    sizing = sizePosition({ symbol, entryPrice: price, atrValue, allowedRisk: budget.allowedRisk, tier, maxContracts: contractRoom(symbol) });
    if (sizing.qty === 0 && tier !== 'none') {
      const micro = { NQ: 'MNQ', ES: 'MES' }[symbol];
      add(true, sizing.byRisk === 0
        ? `One ${symbol} contract would risk $${sizing.riskPerContract}, more than the $${sizing.riskBudget} allowed.${micro ? ` Use ${micro} instead.` : ''}`
        : 'The contract limit is already used up.');
    }
  } else add(true, 'Not enough bars to work out a stop.');

  return {
    strat, run, feed, news, rules, budget, sizing, signalLong: long,
    specCheck: feed.spec ? { ok: feed.spec.match, pointValue: feed.spec.pv, tickSize: feed.spec.tick } : null,
    blocks, warnings: [...rules.warnings, ...(feed.state === 'delayed' ? [`${feed.note} The fill will use that delayed price.`] : [])],
  };
}

/** Approve a strategy: run every check again, then queue the order. */
export async function approve({ strategyId, runId = null, approvedBy = 'admin' }) {
  const t = await buildTicket(strategyId, { runId });
  if (!t) return { ok: false, error: 'Run the analysis first.' };
  if (t.blocks.length) {
    audit('order', `DEMO order blocked on ${t.run.symbol}: ${t.blocks[0]}`, { strategyId, blocks: t.blocks }, 'risk');
    return { ok: false, error: t.blocks[0], blocks: t.blocks };
  }
  // The checks above awaited, so make sure nothing changed in the meantime.
  if (pending.length || !canTrade().ok) return { ok: false, error: 'Another order or a stop came in first. Check again.' };
  const { run, strat, sizing } = t;
  const deployment = {
    id: nextId('dep'), strategyId, strategyName: strat.name, symbol: run.symbol, dataSource: activeSource(),
    approvedBy, approvedAt: new Date().toISOString(), status: 'pending',
  };
  state.deployments.push(deployment);
  persistDeployment(deployment);
  pending.push({ deploymentId: deployment.id, deployment, symbol: run.symbol, strategyName: strat.name, sizing, approvedAt: deployment.approvedAt });
  audit('deploy', `"${strat.name}" approved by the ${approvedBy}: ${sizing.qty} ${run.symbol} will fill on the next 1-minute bar.`, { deploymentId: deployment.id }, approvedBy);
  return { ok: true, deployment, sizing };
}

function finish(order, status, note) {
  pending = pending.filter((o) => o !== order);
  order.deployment.status = status;
  persistDeployment(order.deployment);
  if (note) audit('order', `DEMO order for ${order.qty ?? order.sizing.qty} ${order.symbol} ${status}: ${note}`, { deploymentId: order.deploymentId }, 'risk');
}

/** Drop pending orders (kill switch, account change). */
export function cancelPending(why) {
  const n = pending.length;
  for (const o of [...pending]) finish(o, 'cancelled', why);
  return n;
}

function tryFill(order, bar, now) {
  // The market may have changed since approval, so the rules are checked again.
  const gate = canTrade();
  const news = evaluateNewsGuard(new Date(now));
  const rules = preTradeCheck({ side: 'long', symbol: order.symbol, now: new Date(now), ignoreCooldown: true });
  const feed = feedStatus(order.symbol, now);
  const { sizing } = order;
  const why = !feed.usable ? feed.note : !gate.ok ? gate.reason
    : news.blockNewEntries ? 'a news window opened'
      : rules.blocks[0]
        || (sizing.riskAmount > riskBudget().allowedRisk + 0.01 ? 'the risk left no longer covers it' : null)
        || (sizing.qty > contractRoom(order.symbol) ? 'the contract limit is used up' : null);
  if (why) return finish(order, 'cancelled', why);
  recordOpen({ order, fillPrice: roundToTick(bar.close + sizing.slippage, sizing.tickSize), barTime: bar.t, delayed: feed.state === 'delayed', source: feed.source });
  finish(order, 'live-demo');
}

/** Exit price and reason if this bar takes the position out, else null. */
export function exitOnBar(pos, bar, slippage) {
  if (bar.low <= pos.stop) return { price: Math.min(pos.stop, bar.open) - slippage, reason: 'stop-loss' };
  if (bar.high >= pos.takeProfit) return { price: pos.takeProfit, reason: 'take-profit' };
  return null;
}

/** The contract month changed: the next price is for a different contract. */
export function handleContractChange(symbols) {
  for (const o of pending.filter((x) => symbols.includes(x.symbol))) finish(o, 'cancelled', 'the contract month changed.');
  for (const p of openPositions().filter((x) => symbols.includes(x.symbol))) closeDemoPosition(p.id, p.lastPrice ?? p.entry, 'contract-change');
}

/**
 * New bars arrived: the only thing that moves the demo. After a gap (this
 * computer was asleep) the missed bars come in together, so each one is applied
 * as of its own time: a stop, target or daily close is booked where it happened.
 */
export function handleBars(changed, now = Date.now()) {
  // 1. Existing positions: walk the new bars in time order across contracts, so
  //    limits are applied in the order things happened.
  const steps = Object.entries(changed).flatMap(([symbol, bars]) => bars.map((bar) => ({ symbol, bar }))).sort((a, b) => a.bar.t - b.bar.t);
  const newestT = Object.fromEntries(Object.keys(changed).map((s) => [s, lastBar(s)?.t]));
  for (const { symbol, bar } of steps) {
    let touched = false;
    for (const p of openPositions().filter((x) => x.symbol === symbol && bar.t > x.fillBarT)) {
      const slip = config.risk.slippageTicks * 0.25; // all four contracts tick at 0.25
      const at = now - bar.t > 5 * 60_000 ? bar.t + 60_000 : now;
      // Past this trade's own daily close: it was out at the last price before it.
      const barSession = futuresSession(new Date(bar.t), ruleConfig().flattenBy);
      if (!barSession.open || barSession.tradingDay !== tradingDayKey(new Date(p.openedAt))) {
        closeDemoPosition(p.id, p.lastPrice ?? p.entry, 'flatten-time', Math.min(now, (p.markT || p.fillBarT) + 60_000));
        continue;
      }
      const exit = exitOnBar(p, bar, slip);
      if (exit) closeDemoPosition(p.id, roundToTick(exit.price, 0.25), exit.reason, at);
      else if (bar.t === newestT[symbol] || bar.t > (p.markT || 0)) {
        Object.assign(p, { lastPrice: bar.close, markT: bar.t, unrealizedPnl: +pnlAt(p, bar.close).toFixed(2) });
        persistPosition(p);
      }
      touched = true;
    }
    if (touched) enforceRealtime();
  }

  housekeeping(now); // also starts the new trading day at 6:00 PM ET

  // 2. Pending orders fill on the newest bar, only when that bar is new.
  for (const o of [...pending]) {
    const newest = lastBar(o.symbol);
    if (changed[o.symbol]?.some((b) => b.t === newest.t)) tryFill(o, newest, now);
  }
}

/** Time-based rules. Also runs on a timer, so they work when no bars arrive. */
export function housekeeping(now = Date.now()) {
  rollSession(new Date(now));
  let news = null;
  try { news = evaluateNewsGuard(new Date(now)); } catch { /* the entry gate still blocks */ }
  enforceFlatten({ newsGuard: news, now: new Date(now) });
  enforceRealtime();
  for (const o of [...pending]) {
    if (now - Date.parse(o.approvedAt) > PENDING_TTL_MS) finish(o, 'cancelled', 'no price arrived within 5 minutes.');
  }
}

/** Make an account's rules the ones the demo follows, at that account's size. */
export function useAccountOnDemo(id) {
  if (openPositions().length || pending.length) throw new Error('Close the open demo trade first.');
  const before = getActiveAccount();
  const account = activateAccount(id);
  try { resetPractice(account.accountSize); } catch (e) { activateAccount(before.id); throw e; }
  return account;
}
