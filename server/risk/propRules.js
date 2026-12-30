// =============================================================================
//  propRules.js — the active account's rules, enforced on the DEMO book.
//
//  The demo follows Tradeify's published Growth 100K challenge numbers. A
//  challenge account you add uses the numbers YOU typed in.
//
//  Enforced:
//   • Trailing drawdown (HARD)   net value at or below the floor fails the
//     account. END_OF_DAY: the floor follows the highest end-of-day balance.
//     INTRADAY: it follows the highest net value seen.
//   • Daily loss limit (SOFT)    closes everything, resumes at 6:00 PM ET.
//   • Two losing trades (SOFT)   no more entries until 6:00 PM ET.
//   • Contract cap               minis and micros share one allowance.
//   • No hedging or arbitrage    NQ, MNQ, ES and MES are ONE group: you can never
//     be long one and short another.
//   • Flatten time               all closed by the account's time (4:45 PM ET).
//   • 60 seconds between entries.
//  Reported only: consistency and the 10-second rule.
//
//  Limits are checked on every 1-minute bar received, not on every tick.
// =============================================================================
import { config } from '../config.js';
import { state, persistRisk } from '../store/store.js';
import { getMeta, setMeta } from '../store/db.js';
import { audit } from '../store/audit.js';
import { getActiveAccount } from '../services/accounts.js';
import { contractSpec, TRADEABLE_SYMBOLS } from '../services/contracts.js';
import { futuresSession, tradingDayKey } from '../services/marketClock.js';
import { practicePositions, openPositions, flattenAll, haltText } from './riskManager.js';

const TEN_SECONDS_MS = 10_000;
const SOFT_HALTS = new Set(['daily-loss-limit', 'two-loss-daily-stop']);
const usd = (n) => `$${Math.round(n).toLocaleString('en-US')}`;

// ---------------------------------------------------------------------------
//  Reading the account and the book
// ---------------------------------------------------------------------------

/** Rule configuration of the ACTIVE account. */
export function ruleConfig() {
  const a = getActiveAccount();
  if (!a) return null;
  const firmDaily = a.dailyLossLimit ?? null;
  return {
    account: { id: a.id, label: a.label, type: a.type, firm: a.firm, plan: a.plan, size: a.accountSize },
    size: a.accountSize,
    profitTarget: a.profitTarget ?? null,
    maxDrawdown: a.trailingMaxDrawdown,
    drawdownType: a.config?.drawdownType || 'END_OF_DAY',
    // Every account has a daily limit. If the firm sets none, the lab adds one.
    dailyLossLimit: firmDaily ?? Math.round(a.accountSize * config.risk.labDailyLossPct),
    dailyLimitIsLabs: firmDaily == null,
    consistencyPct: a.consistencyPct ?? null,
    maxMinis: a.config?.maxMinis ?? 0,
    maxMicros: a.config?.maxMicros ?? 0,
    flattenBy: a.flattenByET || '16:45',
    source: a.config?.source || '',
  };
}

const unrealizedTotal = () => openPositions().reduce((s, p) => s + (p.unrealizedPnl || 0), 0);
const netLiq = () => state.risk.equity + unrealizedTotal();
const dayPnl = () => netLiq() - state.risk.startOfDayEquity;
const highWaterMark = () => Number(getMeta('propHwm')) || state.risk.startOfDayEquity;

/** Money open positions would still lose if every stop were hit now. */
function openStopRisk() {
  return openPositions().reduce((sum, p) => {
    const spec = contractSpec(p.symbol);
    if (!spec) return sum;
    const slip = config.risk.slippageTicks * spec.tickSize;
    return sum + Math.max(0, ((p.lastPrice ?? p.entry) - p.stop + slip) * p.qty * spec.pointValue);
  }, 0);
}

/** Share of the contract allowance in use (1 = full), micros and minis together. */
function capUsed(cfg, extra = []) {
  return [...openPositions(), ...extra].reduce((sum, p) => {
    const max = contractSpec(p.symbol)?.micro ? cfg.maxMicros : cfg.maxMinis;
    return sum + (max > 0 ? p.qty / max : Infinity);
  }, 0);
}

/** Contracts of `symbol` that still fit under the account's cap. */
export function contractRoom(symbol, extra = []) {
  const cfg = ruleConfig();
  const max = contractSpec(symbol)?.micro ? cfg.maxMicros : cfg.maxMinis;
  return Math.max(0, Math.floor(max * (1 - capUsed(cfg, extra)) + 1e-9));
}

/**
 * Dollars one new trade may risk. It is the smallest of:
 *   - 33% of the daily limit, so the two-loss stop is reached before that limit;
 *   - 25% of the room above the drawdown floor, so sizes shrink near the floor;
 *   - what is left today, after setting aside what open positions could lose.
 */
export function riskBudget() {
  const cfg = ruleConfig();
  const reserved = openStopRisk();
  const dailyLeft = Math.max(0, cfg.dailyLossLimit + dayPnl());
  const drawdownLeft = Math.max(0, netLiq() - (highWaterMark() - cfg.maxDrawdown));
  const byDaily = cfg.dailyLossLimit * config.risk.propRiskFraction;
  const byDrawdown = drawdownLeft * config.risk.drawdownRiskFraction;
  const perTrade = Math.min(byDaily, byDrawdown);
  const allowed = Math.max(0, Math.min(perTrade, dailyLeft - reserved, drawdownLeft - reserved));
  return {
    byDaily: +byDaily.toFixed(2), byDrawdown: +byDrawdown.toFixed(2),
    perTrade: +perTrade.toFixed(2), dailyLeft: +dailyLeft.toFixed(2),
    drawdownLeft: +drawdownLeft.toFixed(2), reserved: +reserved.toFixed(2),
    allowedRisk: +allowed.toFixed(2),
  };
}

// ---------------------------------------------------------------------------
//  Individual guards
// ---------------------------------------------------------------------------

/** Time left before the next entry is allowed. */
export function cooldownStatus() {
  const seconds = config.risk.tradeCooldownSeconds;
  const last = Math.max(0, ...practicePositions().map((p) => Date.parse(p.openedAt) || 0));
  const remainingSec = last ? Math.max(0, Math.ceil(seconds - (Date.now() - last) / 1000)) : 0;
  return { cooldownSeconds: seconds, remainingSec, ok: remainingSec === 0 };
}

export function lossStopStatus() {
  const max = config.risk.maxLossesPerDay;
  const today = tradingDayKey();
  const lossesToday = practicePositions().filter((p) =>
    p.status === 'closed' && p.pnl < 0 && p.closedAt && tradingDayKey(new Date(p.closedAt)) === today).length;
  return { enabled: max > 0, maxLossesPerDay: max, lossesToday, breached: max > 0 && lossesToday >= max };
}

/** Positions on the other side of the market, in ANY of the four contracts. */
function opposing(symbol, side) {
  if (!TRADEABLE_SYMBOLS.includes(symbol)) return [];
  return openPositions().filter((p) => TRADEABLE_SYMBOLS.includes(p.symbol) && p.side !== side);
}

function tenSecondStats() {
  const closed = practicePositions().filter((p) => p.status === 'closed' && p.closedAt);
  const held = (p) => Date.parse(p.closedAt) - Date.parse(p.openedAt) > TEN_SECONDS_MS;
  const profit = (list) => list.reduce((s, p) => s + Math.max(0, p.pnl || 0), 0);
  const long = closed.filter(held);
  const pctTrades = closed.length ? long.length / closed.length : 1;
  const pctProfit = profit(closed) > 0 ? profit(long) / profit(closed) : 1;
  const ok = pctTrades > 0.5 && pctProfit > 0.5;
  return {
    ok, totalTrades: closed.length,
    note: !closed.length ? 'No closed trades yet.'
      : `${Math.round(pctTrades * 100)}% of trades and ${Math.round(pctProfit * 100)}% of profit came from trades held over 10 seconds (each must be over 50%).`,
  };
}

function consistencyStats(cfg) {
  if (cfg.consistencyPct == null) return { applicable: false, ok: true, note: 'This account has no consistency rule.' };
  const byDay = new Map();
  for (const p of practicePositions()) {
    if (p.status !== 'closed' || !p.closedAt) continue;
    const day = tradingDayKey(new Date(p.closedAt));
    byDay.set(day, (byDay.get(day) || 0) + (p.pnl || 0));
  }
  const total = [...byDay.values()].reduce((a, b) => a + b, 0);
  const best = Math.max(0, ...byDay.values());
  const cap = Math.round(cfg.consistencyPct * 100);
  if (total <= 0) return { applicable: true, ok: true, note: `No net profit yet. The best day must stay at or under ${cap}% of total profit.` };
  const pct = (best / total) * 100;
  return { applicable: true, ok: pct <= cap, note: `Best day is ${pct.toFixed(0)}% of total profit (limit ${cap}%).` };
}

// ---------------------------------------------------------------------------
//  Status for the UI, the gate and the journal
// ---------------------------------------------------------------------------
export function evaluateRules() {
  const cfg = ruleConfig();
  if (!cfg) return { ok: false, error: 'No active account profile.' };
  const nl = netLiq();
  const hwm = highWaterMark();
  const floor = hwm - cfg.maxDrawdown;
  const today = dayPnl();
  const ls = lossStopStatus();
  const cd = cooldownStatus();
  const session = futuresSession(new Date(), cfg.flattenBy);
  const used = capUsed(cfg);
  const profit = nl - cfg.size;
  const failed = getMeta('propTrailingFailed') === '1';
  const eod = cfg.drawdownType === 'END_OF_DAY';

  return {
    ok: true,
    account: cfg.account,
    source: cfg.source,
    netLiq: +nl.toFixed(2),
    equity: +state.risk.equity.toFixed(2),
    unrealized: +unrealizedTotal().toFixed(2),
    halted: state.risk.halted,
    haltReason: state.risk.haltReason,
    haltText: state.risk.halted ? haltText(state.risk.haltReason) : null,
    killSwitch: state.risk.killSwitch,
    failed,
    session,
    trailingDrawdown: {
      limit: cfg.maxDrawdown, type: cfg.drawdownType, highWaterMark: +hwm.toFixed(2), floor: +floor.toFixed(2),
      cushion: +(nl - floor).toFixed(2), breached: failed || nl <= floor, severity: 'HARD',
      note: failed ? 'Limit reached: this practice account has failed.'
        : `${usd(nl - floor)} above the ${usd(floor)} floor, which follows the highest ${eod ? 'end-of-day balance' : 'net value'}.`,
    },
    dailyLossLimit: {
      limit: cfg.dailyLossLimit, setByLab: cfg.dailyLimitIsLabs, dayPnl: +today.toFixed(2),
      remaining: +Math.max(0, cfg.dailyLossLimit + today).toFixed(2),
      breached: today <= -cfg.dailyLossLimit || state.risk.haltReason === 'daily-loss-limit', severity: 'SOFT',
      note: `${usd(Math.max(0, cfg.dailyLossLimit + today))} of ${usd(cfg.dailyLossLimit)} left today.`
        + (cfg.dailyLimitIsLabs ? ' Your firm sets no daily limit, so this is the lab\'s own safety limit.' : ''),
    },
    profitTarget: cfg.profitTarget == null ? null : {
      target: cfg.profitTarget, profit: +profit.toFixed(2), reached: profit >= cfg.profitTarget,
      pct: Math.max(0, Math.min(100, +((profit / cfg.profitTarget) * 100).toFixed(1))),
      note: `${profit < 0 ? '-' : ''}${usd(Math.abs(profit))} of ${usd(cfg.profitTarget)}.`,
    },
    contracts: {
      maxMinis: cfg.maxMinis, maxMicros: cfg.maxMicros, usedPct: +(used * 100).toFixed(0),
      note: `Up to ${cfg.maxMinis} minis or ${cfg.maxMicros} micros at once. ${Math.round(used * 100)}% in use.`,
    },
    lossStop: { ...ls, note: `${ls.lossesToday} of ${ls.maxLossesPerDay} losing trades today. Entries stop for the day at ${ls.maxLossesPerDay}.` },
    consistency: consistencyStats(cfg),
    tenSecondRule: tenSecondStats(),
    flatten: {
      byET: session.flattenAt,
      note: `Everything is closed at ${session.flattenAt} ET${session.earlyClose ? ' (early close)' : ''}. No position is held into the next session.`,
    },
    noHedging: { enabled: true, note: 'NQ, MNQ, ES and MES count as one market. You cannot be long one and short another.' },
    cooldown: { ...cd, note: cd.ok ? `Ready. At least ${cd.cooldownSeconds} seconds between entries.` : `${cd.remainingSec}s until the next entry is allowed.` },
  };
}

/** Every rule a new entry must pass. Returns { ok, blocks, warnings, snapshot }. */
export function preTradeCheck({ side = 'long', symbol, now = new Date(), ignoreCooldown = false } = {}) {
  const s = evaluateRules();
  if (!s.ok) return { ok: false, blocks: [s.error], warnings: [], snapshot: null };
  const blocks = [];
  const warnings = [];
  const session = futuresSession(now, ruleConfig().flattenBy);

  if (s.failed || s.trailingDrawdown.breached) blocks.push('Maximum drawdown reached: this practice account has failed.');
  if (s.dailyLossLimit.breached) blocks.push('Daily loss limit reached. Entries resume at 6:00 PM ET.');
  if (s.lossStop.breached && !s.halted) blocks.push(`${s.lossStop.lossesToday} losing trades today. Entries resume at 6:00 PM ET.`);
  if (!session.open) blocks.push(session.reason);
  if (!s.cooldown.ok && !ignoreCooldown) blocks.push(`Cooldown: ${s.cooldown.remainingSec}s until the next entry.`);
  for (const p of opposing(symbol, side)) {
    blocks.push(`No hedging or arbitrage: you are ${p.side} ${p.symbol}, so you cannot go ${side} ${symbol}.`);
  }
  if (session.open && session.minutesToFlatten <= 15) warnings.push(`Only ${session.minutesToFlatten} minutes until everything is closed for the day.`);
  if (!s.consistency.ok) warnings.push(s.consistency.note);
  return { ok: blocks.length === 0, blocks, warnings, snapshot: s };
}

// ---------------------------------------------------------------------------
//  Enforcement
// ---------------------------------------------------------------------------

function halt(reason, message, meta = {}) {
  // The kill switch keeps its own flag, so the reason here can be overwritten.
  Object.assign(state.risk, { halted: true, haltReason: reason });
  persistRisk();
  audit('propRules', message, meta, 'propRules');
}

/** Apply drawdown, daily-loss and two-loss limits. Runs after every new bar. */
export function enforceRealtime() {
  const cfg = ruleConfig();
  if (!cfg) return;
  const nl = netLiq();
  if (cfg.drawdownType === 'INTRADAY' && nl > highWaterMark()) setMeta('propHwm', nl);

  const floor = highWaterMark() - cfg.maxDrawdown;
  if (nl <= floor && getMeta('propTrailingFailed') !== '1') {
    const closed = flattenAll('drawdown-limit');
    setMeta('propTrailingFailed', '1');
    state.risk.agentsEnabled = false;
    halt('drawdown-fail', `MAX DRAWDOWN reached: net value ${usd(nl)}, floor ${usd(floor)}. Account failed; ${closed} position(s) closed.`, { netLiq: nl, floor });
    return;
  }
  if (state.risk.haltReason === 'drawdown-fail') return;

  if (dayPnl() <= -cfg.dailyLossLimit && state.risk.haltReason !== 'daily-loss-limit') {
    const loss = dayPnl();
    const closed = flattenAll('daily-loss-limit');
    halt('daily-loss-limit', `DAILY LOSS LIMIT reached: ${usd(loss)} today, limit ${usd(cfg.dailyLossLimit)}. ${closed} position(s) closed; entries resume at 6:00 PM ET.`, { loss });
    return;
  }
  const ls = lossStopStatus();
  if (ls.breached && !SOFT_HALTS.has(state.risk.haltReason)) {
    halt('two-loss-daily-stop', `TWO-LOSS STOP: ${ls.lossesToday} losing trades today. Entries resume at 6:00 PM ET.`);
  }
}

/** Close everything when the session, or a news window, requires being flat. */
export function enforceFlatten({ newsGuard = null, now = new Date() } = {}) {
  if (!openPositions().length) return { flattened: 0 };
  const session = futuresSession(now, ruleConfig()?.flattenBy);
  const overnight = openPositions().some((p) => tradingDayKey(new Date(p.openedAt)) !== session.tradingDay);
  const reason = newsGuard?.flattenRequired ? 'news-guard' : overnight ? 'new-session' : !session.open ? 'flatten-time' : null;
  if (!reason) return { flattened: 0 };
  const flattened = flattenAll(reason);
  audit(reason === 'news-guard' ? 'news-guard' : 'propRules',
    `FLATTEN (${reason}): ${flattened} demo position(s) closed at the last received price.`, { flattened }, 'propRules');
  return { flattened, reason };
}

/**
 * Start a new trading day at 6:00 PM ET: lock in the end-of-day balance for the
 * trailing drawdown, reset today's loss count and lift the soft halts. The kill
 * switch and a failed account are never lifted here.
 */
export function rollSession(now = new Date()) {
  const day = tradingDayKey(now);
  if (getMeta('tradingDay') === day) return false;
  enforceFlatten({ now });
  const first = getMeta('tradingDay') == null;
  if (state.risk.equity > highWaterMark()) setMeta('propHwm', state.risk.equity);
  const r = state.risk;
  r.startOfDayEquity = r.equity;
  r.realizedPnlToday = 0;
  if (SOFT_HALTS.has(r.haltReason)) {
    Object.assign(r, r.killSwitch ? { haltReason: 'kill-switch' } : { halted: false, haltReason: null });
  }
  persistRisk();
  setMeta('tradingDay', day);
  if (!first) audit('propRules', `New trading day ${day}: starting balance ${usd(r.equity)}, drawdown floor ${usd(highWaterMark() - (ruleConfig()?.maxDrawdown || 0))}.`, {}, 'propRules');
  return true;
}

/**
 * Start a fresh practice account at `size`. Earlier trades stay in the database
 * and journal but no longer count. Refused while a trade is open, and refused as
 * a way around today's limits: after a trade today, only a failed account may
 * restart before 6:00 PM ET.
 */
export function resetPractice(size, { actor = 'admin', force = false } = {}) {
  if (openPositions().length) throw new Error('Close the open demo trade first.');
  const failed = getMeta('propTrailingFailed') === '1';
  const tradedToday = practicePositions().some((p) => p.closedAt && tradingDayKey(new Date(p.closedAt)) === tradingDayKey());
  if (!force && tradedToday && !failed) throw new Error('You already traded today. The practice balance can restart after 6:00 PM ET.');
  const r = state.risk;
  Object.assign(r, { equity: size, startOfDayEquity: size, realizedPnlToday: 0, agentsEnabled: !r.killSwitch });
  Object.assign(r, r.killSwitch ? { halted: true, haltReason: 'kill-switch' } : { halted: false, haltReason: null });
  persistRisk();
  setMeta('propHwm', size);
  setMeta('propTrailingFailed', '0');
  setMeta('practiceSince', new Date().toISOString());
  setMeta('tradingDay', tradingDayKey());
  audit('accounts', `Practice account restarted at ${usd(size)}. Earlier demo trades are kept but no longer count.`, { size }, actor);
}
