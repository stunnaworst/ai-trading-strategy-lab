// =============================================================================
//  lab.test.js — run with `npm test`. Uses a throwaway database and admin folder,
//  so it never touches the real ones. The bars here are made up for testing.
// =============================================================================
import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lab-test-'));
process.env.LAB_DB_PATH = path.join(dir, 'lab.db');
process.env.LAB_ADMIN_DIR = path.join(dir, 'admin');

const { ingest, parseMessage, feedStatus, aggregate, onBars } = await import('../server/services/tradingview.js');
const { sizePosition, openPositions, practicePositions, killSwitch, rearm, canTrade, riskState } = await import('../server/risk/riskManager.js');
const { preTradeCheck, riskBudget, contractRoom, resetPractice, evaluateRules, rollSession, enforceFlatten } = await import('../server/risk/propRules.js');
const trading = await import('../server/services/demoTrading.js');
const { ensureDemoAccount, validateRules, addAccount, getActiveAccount, activateAccount } = await import('../server/services/accounts.js');
const { futuresSession, tradingDayKey } = await import('../server/services/marketClock.js');
const { state } = await import('../server/store/store.js');
const { recordOpen } = await import('../server/risk/riskManager.js');
const { setMeta } = await import('../server/store/db.js');
const { UNIVERSE, config } = await import('../server/config.js');

const MIN = 60_000;
const spec = (s) => UNIVERSE.find((u) => u.symbol === s);
const bar = (t, o, h = o, l = o, c = o) => [t / MIN, o, h, l, c, 10];
const message = (symbol, rows, extra = {}) => ({
  v: 1, tf: '1', bars: { [symbol]: { pv: spec(symbol).pointValue, tick: 0.25, b: rows, ...extra } },
});

ensureDemoAccount();
onBars(trading.handleBars);
after(() => fs.rmSync(dir, { recursive: true, force: true }));

// Give each test a clean $100,000 book with no cooldown.
beforeEach(() => {
  for (const p of openPositions()) p.status = 'closed';
  state.positions.length = 0;
  config.risk.tradeCooldownSeconds = 0;
  state.risk.killSwitch = false;
  resetPractice(100000, { force: true });
});

/** Open a position straight away at `price`, skipping the approval flow. */
function open(symbol, qty, price = 20000, stopDistance = 10, t = Date.now() - 30 * MIN) {
  const s = spec(symbol);
  return recordOpen({
    order: { symbol, strategyName: 't', deploymentId: null, sizing: { qty, stopDistance, targetDistance: stopDistance * 1.5, tickSize: 0.25, pointValue: s.pointValue, riskAmount: 1 } },
    fillPrice: price, barTime: t, delayed: false,
  });
}
const feed = (symbol, rows, now = Date.now()) => trading.handleBars({ [symbol]: rows.map(([m, o, h, l, c, v]) => ({ t: m * MIN, open: o, high: h, low: l, close: c, volume: v })) }, now);

// --- Sizing -------------------------------------------------------------------
test('sizing uses each contract\'s own dollars per point', () => {
  // 2 x ATR 10 = 20 points, + 1 tick slippage = 20.25 points at risk.
  for (const [symbol, perContract, qty] of [['NQ', 405, 2], ['MNQ', 40.5, 20], ['ES', 1012.5, 0], ['MES', 101.25, 8]]) {
    const r = sizePosition({ symbol, entryPrice: 6000, atrValue: 10, allowedRisk: 825, tier: 'full' });
    assert.equal(r.riskPerContract, perContract, symbol);
    assert.equal(r.qty, qty, symbol);
    assert.ok(r.riskAmount <= 825);
    assert.equal(r.stop, 5980);
    assert.equal(r.takeProfit, 6030);
  }
});
test('half tier halves the budget, no tier means no trade, the cap holds', () => {
  const a = { symbol: 'MNQ', entryPrice: 20000, atrValue: 10, allowedRisk: 825 };
  assert.equal(sizePosition({ ...a, tier: 'half' }).qty, 10);
  assert.equal(sizePosition({ ...a, tier: 'none' }).qty, 0);
  const capped = sizePosition({ ...a, tier: 'full', maxContracts: 5 });
  assert.equal(capped.qty, 5);
  assert.equal(capped.cappedBy, 'contract limit');
});
test('stops and targets land on the tick', () => {
  const r = sizePosition({ symbol: 'NQ', entryPrice: 20000.13, atrValue: 7.77, allowedRisk: 5000 });
  for (const p of [r.entry, r.stop, r.takeProfit]) assert.equal((p * 4) % 1, 0);
});
test('demo rules: 8 minis or 80 micros shared, $825 per trade', () => {
  assert.equal(riskBudget().perTrade, 825);
  assert.equal(contractRoom('NQ'), 8);
  assert.equal(contractRoom('MES'), 80);
  open('NQ', 4);
  assert.equal(contractRoom('ES'), 4);
  assert.equal(contractRoom('MNQ'), 40);
});

// --- Feed ----------------------------------------------------------------------
test('bad messages are refused whole', () => {
  const t = Math.floor(Date.now() / MIN) * MIN - MIN;
  const ok = message('MNQ', [bar(t, 20000, 20001, 19999, 20000.5)]);
  assert.doesNotThrow(() => parseMessage(ok));
  assert.throws(() => parseMessage({ ...ok, tf: '5' }), /1-minute/);
  assert.throws(() => parseMessage(message('MNQ', [bar(t, 20000, 19990, 19999, 20000)])), /impossible/);
  assert.throws(() => parseMessage(message('MNQ', [bar(t, 20000.1)])), /tick/);
  assert.throws(() => parseMessage(message('MNQ', [bar(t + 60 * MIN, 20000)])), /range/);
  assert.throws(() => parseMessage({ v: 1, tf: '1', bars: { AAPL: { pv: 1, tick: 0.01, b: [] } } }), /unknown/);
  assert.throws(() => parseMessage({ v: 1, tf: '1', bars: {} }), /no bars/);
});
test('a wrong point value from TradingView blocks the contract', () => {
  const t = Math.floor(Date.now() / MIN) * MIN - MIN;
  ingest(message('MES', [bar(t, 6000)], { pv: 50 }));
  assert.equal(feedStatus('MES').state, 'mismatch');
  assert.equal(feedStatus('MES').usable, false);
  ingest(message('MES', [bar(t, 6000)]));
  assert.notEqual(feedStatus('MES').state, 'mismatch');
});
test('unfinished 5-minute bars are left out', () => {
  const base = Math.floor(Date.now() / (5 * MIN)) * 5 * MIN - 60 * MIN;
  const m = (i) => ({ t: base + i * MIN, open: 1, high: 2, low: 1, close: 1, volume: 1 });
  assert.equal(aggregate([0, 1, 2, 3, 4, 5, 6].map(m), 5).length, 1);
  assert.equal(aggregate([0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map(m), 5).length, 2);
});

// --- Trade life ---------------------------------------------------------------
test('stop first when one bar touches both; a gap exits at the worse price', () => {
  const pos = { stop: 100, takeProfit: 110 };
  assert.deepEqual(trading.exitOnBar(pos, { open: 105, high: 111, low: 99 }, 0.25), { price: 99.75, reason: 'stop-loss' });
  assert.deepEqual(trading.exitOnBar(pos, { open: 95, high: 96, low: 94 }, 0.25), { price: 94.75, reason: 'stop-loss' });
  assert.deepEqual(trading.exitOnBar(pos, { open: 105, high: 110, low: 104 }, 0.25), { price: 110, reason: 'take-profit' });
  assert.equal(trading.exitOnBar(pos, { open: 105, high: 106, low: 104 }, 0.25), null);
});
test('profit and loss use dollars per point', () => {
  const p = open('ES', 2, 6000, 10);
  const t = Date.now() - 20 * MIN;
  feedOpenSession('ES', [bar(t, 6001, 6016, 6001, 6010)]);
  assert.equal(p.status, 'closed');
  assert.equal(p.pnl, 15 * 2 * 50);
  assert.equal(state.risk.equity, 101500);
});
test('the fill bar itself never triggers an exit', () => {
  const t = Math.floor(Date.now() / MIN) * MIN - 20 * MIN;
  const p = open('MNQ', 1, 20000, 10, t);
  feedOpenSession('MNQ', [bar(t, 20000, 20100, 19900, 20000)]);
  assert.equal(p.status, 'open');
});

// Use a weekday 3:30 PM ET clock (after the fallback news window) so the rules allow the position to stay.
function feedOpenSession(symbol, rows) {
  const now = new Date('2026-12-30T20:30:00Z').getTime();
  for (const p of openPositions()) p.openedAt = new Date(now - 5 * MIN).toISOString();
  setMeta('practiceSince', '2026-01-01T00:00:00Z');
  setMeta('tradingDay', tradingDayKey(new Date(now)));
  feed(symbol, rows, now);
}

// --- Rules --------------------------------------------------------------------
const OPEN = new Date('2026-12-30T16:00:00Z'); // Wed 11:00 AM ET
test('no arbitrage: the four contracts are one group', () => {
  const p = open('MNQ', 1);
  for (const symbol of ['NQ', 'MNQ', 'ES', 'MES']) {
    assert.ok(preTradeCheck({ side: 'long', symbol, now: OPEN }).ok, symbol);
    const short = preTradeCheck({ side: 'short', symbol, now: OPEN });
    assert.match(short.blocks.join(), /arbitrage/, symbol);
  }
  p.side = 'short';
  assert.match(preTradeCheck({ side: 'long', symbol: 'ES', now: OPEN }).blocks.join(), /arbitrage/);
});
test('daily loss limit closes everything and lifts the next day', () => {
  open('NQ', 4, 20000, 500);
  feedOpenSession('NQ', [bar(Date.now() - 10 * MIN, 19965)]); // 35 x 4 x $20 = $2,800
  assert.equal(openPositions().length, 0);
  assert.equal(riskState().haltReason, 'daily-loss-limit');
  assert.equal(canTrade().ok, false);
  rearm(); // the kill-switch re-arm must not lift it
  assert.equal(canTrade().ok, false);
  rollSession(new Date('2026-12-30T23:30:00Z')); // 6:30 PM ET
  assert.equal(canTrade().ok, true);
});
test('drawdown fails the account; a new day does not lift it', () => {
  open('NQ', 4, 20000, 500);
  feedOpenSession('NQ', [bar(Date.now() - 10 * MIN, 19950)]); // $4,000
  assert.equal(riskState().haltReason, 'drawdown-fail');
  rollSession(new Date('2026-12-30T23:30:00Z'));
  assert.equal(canTrade().ok, false);
  resetPractice(100000);
  assert.equal(canTrade().ok, true);
});
test('two losing trades stop entries', () => {
  for (let i = 0; i < 2; i++) {
    open('MNQ', 1);
    feedOpenSession('MNQ', [bar(Date.now() - 5 * MIN, 19980)]);
  }
  // closedAt is the real clock, so check on the same day key.
  assert.equal(practicePositions().filter((p) => p.pnl < 0).length, 2);
  assert.equal(evaluateRules().lossStop.lossesToday, 2);
  assert.equal(riskState().haltReason, 'two-loss-daily-stop');
});
test('kill switch closes and blocks; re-arm clears only the switch', () => {
  open('MES', 2, 6000);
  assert.equal(killSwitch().closed, 1);
  assert.equal(canTrade().ok, false);
  rollSession(new Date('2027-01-05T23:30:00Z'));
  assert.equal(canTrade().ok, false, 'a new day must not lift the kill switch');
  rearm();
  assert.equal(canTrade().ok, true);
});
test('sessions: flatten time, evening open, weekend, holiday', () => {
  assert.equal(futuresSession(new Date('2026-12-30T21:44:00Z')).open, true); // 4:44 PM
  assert.equal(futuresSession(new Date('2026-12-30T21:45:00Z')).open, false); // 4:45 PM
  assert.equal(futuresSession(new Date('2026-12-30T23:05:00Z')).open, true); // 6:05 PM
  assert.equal(futuresSession(new Date('2027-01-02T15:00:00Z')).open, false); // Saturday
  assert.equal(futuresSession(new Date('2027-01-01T15:00:00Z')).open, false); // New Year
  assert.equal(tradingDayKey(new Date('2027-01-03T23:30:00Z')), '2027-01-04'); // Sunday evening
});
test('everything is closed at the flatten time', () => {
  const p = open('MNQ', 1);
  p.openedAt = '2026-12-30T16:00:00Z';
  setMeta('practiceSince', '2026-01-01T00:00:00Z');
  assert.equal(enforceFlatten({ now: new Date('2026-12-30T21:00:00Z') }).flattened, 0);
  assert.equal(enforceFlatten({ now: new Date('2026-12-30T21:46:00Z') }).flattened, 1);
});

// --- Accounts -----------------------------------------------------------------
test('a challenge account must answer every rule', () => {
  const { errors } = validateRules({ type: 'PROP_CHALLENGE' });
  for (const k of ['label', 'accountSize', 'profitTarget', 'maxDrawdown', 'drawdownType', 'dailyLossLimit', 'consistencyPct', 'maxMinis', 'maxMicros', 'flattenByET']) assert.ok(errors[k], k);
});
const answers = { label: 'Mine', accountSize: 50000, profitTarget: 3000, maxDrawdown: 2000, drawdownType: 'END_OF_DAY', noDailyLoss: true, noConsistency: true, maxMinis: 4, maxMicros: 40, flattenByET: '16:45' };
test('a complete challenge can drive the demo; a live account cannot', () => {
  const c = addAccount({ ...answers, type: 'PROP_CHALLENGE' });
  assert.ok(c.ok);
  trading.useAccountOnDemo(c.account.id);
  assert.equal(state.risk.equity, 50000);
  assert.equal(evaluateRules().dailyLossLimit.setByLab, true);
  const live = addAccount({ ...answers, type: 'LIVE_FUNDED', label: 'Live' });
  assert.throws(() => activateAccount(live.account.id), /locked/);
  activateAccount(getActiveAccount().id);
  ensureDemoAccount();
  trading.useAccountOnDemo('acct_1');
});
