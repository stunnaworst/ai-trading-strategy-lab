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

const { ingest, ingestFree, parseMessage, feedStatus, aggregate, onBars, onContractChange, minuteBars } = await import('../server/services/tradingview.js');
const { sizePosition, openPositions, practicePositions, killSwitch, rearm, canTrade, riskState } = await import('../server/risk/riskManager.js');
const { preTradeCheck, riskBudget, contractRoom, resetPractice, evaluateRules, rollSession, enforceFlatten } = await import('../server/risk/propRules.js');
const trading = await import('../server/services/demoTrading.js');
const { ensureDemoAccount, validateRules, addAccount, getActiveAccount, activateAccount } = await import('../server/services/accounts.js');
const { futuresSession, tradingDayKey } = await import('../server/services/marketClock.js');
const { state } = await import('../server/store/store.js');
const { recordOpen } = await import('../server/risk/riskManager.js');
const { parseBars, etStamp } = await import('../server/services/freeFeed.js');
const agent = await import('../server/services/autopilot.js');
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
onContractChange(trading.handleContractChange);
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
const NOON = new Date('2026-12-30T20:30:00Z').getTime(); // Wed 3:30 PM ET, after the fallback news window
function open(symbol, qty, price = 20000, stopDistance = 10, t = NOON - 30 * MIN) {
  const s = spec(symbol);
  return recordOpen({
    order: { symbol, strategyName: 't', deploymentId: null, sizing: { qty, stopDistance, targetDistance: stopDistance * 1.5, tickSize: 0.25, pointValue: s.pointValue, riskAmount: 1 } },
    fillPrice: price, barTime: t, delayed: false,
  });
}
const feed = (symbol, rows, now = Date.now()) => trading.handleBars({ [symbol]: rows.map(([m, o, h, l, c, v]) => ({ t: m * MIN, open: o, high: h, low: l, close: c, volume: v })) }, now);

// --- Sizing -------------------------------------------------------------------
test('sizing uses each contract\'s own dollars per point', () => {
  // 2 x ATR 10 = 20 points, + 1 tick slippage = 20.25 points, + round-trip fees.
  for (const [symbol, perContract, qty] of [['NQ', 410.76, 2], ['MNQ', 42.32, 19], ['ES', 1018.26, 0], ['MES', 103.07, 8]]) {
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
  assert.equal(sizePosition({ ...a, tier: 'half' }).qty, 9);
  assert.equal(sizePosition({ ...a, tier: 'none' }).qty, 0);
  const capped = sizePosition({ ...a, tier: 'full', maxContracts: 5 });
  assert.equal(capped.qty, 5);
  assert.equal(capped.cappedBy, 'contract limit');
});
test('stops and targets land on the tick', () => {
  const r = sizePosition({ symbol: 'NQ', entryPrice: 20000.13, atrValue: 7.77, allowedRisk: 5000 });
  for (const p of [r.entry, r.stop, r.takeProfit]) assert.equal((p * 4) % 1, 0);
});
test('size shrinks as the drawdown room shrinks', () => {
  state.risk.equity = 98500; // $2,000 of the $3,500 room left
  state.risk.startOfDayEquity = 98500;
  assert.equal(riskBudget().perTrade, 500);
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
  const t = NOON - 20 * MIN;
  feedOpenSession('ES', [bar(t, 6001, 6016, 6001, 6010)]);
  assert.equal(p.status, 'closed');
  assert.equal(p.pnl, 15 * 2 * 50 - 2 * 5.76); // after fees
  assert.equal(state.risk.equity, 101488.48);
});
test('the fill bar itself never triggers an exit', () => {
  const t = NOON - 20 * MIN;
  const p = open('MNQ', 1, 20000, 10, t);
  feedOpenSession('MNQ', [bar(t, 20000, 20100, 19900, 20000)]);
  assert.equal(p.status, 'open');
});

test('bars missed while asleep are applied at their own time', () => {
  const p = open('MNQ', 1, 20000, 10);
  p.openedAt = new Date(NOON - 29 * MIN).toISOString();
  setMeta('practiceSince', '2026-01-01T00:00:00Z');
  setMeta('tradingDay', '2026-12-30');
  const next = NOON + 6 * 60 * MIN; // 9:30 PM ET, already the next trading day
  feed('MNQ', [bar(NOON, 20001), bar(NOON + 5 * MIN, 19985), bar(next - MIN, 20050)], next);
  assert.equal(p.closeReason, 'stop-loss');
  assert.equal(p.closedAt, new Date(NOON + 6 * MIN).toISOString());
});
test('a trade carried past the daily close while asleep exits at the last price before it', () => {
  const p = open('MNQ', 1, 20000, 10);
  p.openedAt = new Date(NOON - 29 * MIN).toISOString();
  setMeta('practiceSince', '2026-01-01T00:00:00Z');
  setMeta('tradingDay', '2026-12-30');
  const next = NOON + 6 * 60 * MIN;
  feed('MNQ', [bar(NOON, 20003), bar(next - MIN, 19900)], next);
  assert.equal(p.closeReason, 'flatten-time');
  assert.equal(p.exit, 20003);
});

function feedOpenSession(symbol, rows) {
  const now = NOON;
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
  feedOpenSession('NQ', [bar(NOON - 10 * MIN, 19965)]); // 35 x 4 x $20 = $2,800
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
  feedOpenSession('NQ', [bar(NOON - 10 * MIN, 19950)]); // $4,000
  assert.equal(riskState().haltReason, 'drawdown-fail');
  rollSession(new Date('2026-12-30T23:30:00Z'));
  assert.equal(canTrade().ok, false);
  resetPractice(100000);
  assert.equal(canTrade().ok, true);
});
test('two losing trades stop entries', () => {
  for (let i = 0; i < 2; i++) {
    open('MNQ', 1);
    feedOpenSession('MNQ', [bar(NOON - 4 * MIN, 19980)]);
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
test('holidays: full closes and 1 PM halts', () => {
  assert.equal(futuresSession(new Date('2027-01-18T16:00:00Z')).open, true); // MLK Day, 11:00 AM
  assert.equal(futuresSession(new Date('2027-01-18T17:59:00Z')).open, false); // 12:59 PM
  assert.equal(futuresSession(new Date('2027-01-18T23:05:00Z')).open, true); // 6:05 PM
  assert.equal(futuresSession(new Date('2027-01-01T01:00:00Z')).open, false); // the evening before New Year's Day
});

// --- Free feed ----------------------------------------------------------------
const free = (rows, symbol = 'NQH27') => ({ barData: { symbol, priceBars: rows.map(([t, p]) => ({ open: `${p}.0000`, high: `${p}.0000`, low: `${p}.0000`, close: `${p}.0000`, volume: 5, tradeTimeinMills: t })) } });
test('free feed: unfinished and wrong-looking bars are not used', () => {
  assert.equal(etStamp(Date.parse('2026-12-30T05:01:04Z')), '20261230000104');
  const r = parseBars(free([[NOON - 2 * MIN, 28000], [NOON - MIN, 28001], [NOON, 28002]]), 'NQ', NOON + 15_000);
  assert.deepEqual(r.bars.map((b) => b.close), [28000, 28001]);
  assert.throws(() => parseBars(free([[NOON - MIN, 28000]], 'ESH27'), 'NQ', NOON), /contract/);
  assert.throws(() => parseBars(free([[NOON - MIN, '28000.1']]), 'NQ', NOON), /tick|impossible/);
  assert.throws(() => parseBars({}, 'NQ', NOON), /contract/);
});
test('a new contract month clears old bars and closes the trade first', () => {
  const t = Math.floor(Date.now() / MIN) * MIN;
  const b = (min, p) => ({ t: t - min * MIN, open: p, high: p, low: p, close: p, volume: 1 });
  ingestFree([{ root: 'NQ', symbols: ['NQ', 'MNQ'], contract: 'NQH27', bars: [b(4, 20000), b(3, 20001)] }]);
  const p = open('MNQ', 1, 20000, 10, t - 4 * MIN);
  p.lastPrice = 20001;
  ingestFree([{ root: 'NQ', symbols: ['NQ', 'MNQ'], contract: 'NQM27', bars: [b(2, 20250)] }]);
  assert.equal(p.closeReason, 'contract-change');
  assert.equal(p.exit, 20001);
  assert.deepEqual(minuteBars('MNQ').map((x) => x.close), [20250]);
});

// --- Agent --------------------------------------------------------------------
const setup = (over = {}) => ({ signal: 'long', confluence: { score: 5 }, consensus: { score: 80 }, votes: [], ...over });
test('the agent only passes a setup that meets every rule', () => {
  assert.equal(agent.setupProblem(setup(), 'k'), null);
  assert.match(agent.setupProblem(setup({ signal: 'flat' }), 'k'), /signal/);
  assert.match(agent.setupProblem(setup({ confluence: { score: 2 } }), 'k'), /Checklist/);
  assert.match(agent.setupProblem(setup({ consensus: { score: 65 } }), 'k'), /vote/);
  assert.match(agent.setupProblem(setup({ votes: [{ agentId: 'execution', vote: 'reject' }] }), 'k'), /risk/);
});
test('the agent stands aside when it should', () => {
  const at = (iso) => agent.preflight(Date.parse(iso))?.code;
  assert.equal(at('2027-01-02T15:00:00Z'), 'closed'); // Saturday
  assert.equal(at('2026-12-30T21:35:00Z'), 'closing'); // 4:35 PM ET
  assert.equal(at('2026-12-30T16:00:00Z'), 'news'); // fallback news window
  agent.setApprovalMode('manual');
  assert.equal(at('2026-12-30T20:30:00Z'), 'manual');
  agent.setApprovalMode('agent');
  open('MNQ', 1);
  assert.equal(at('2026-12-30T20:30:00Z'), 'holding');
  killSwitch();
  assert.equal(at('2026-12-30T20:30:00Z'), 'stopped');
  rearm();
  assert.throws(() => agent.setApprovalMode('x'), /Choose/);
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
