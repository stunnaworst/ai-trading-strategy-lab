// =============================================================================
//  propRules.js — DEMO-ENFORCED prop-firm rule engine (D10).
//
//  This models the Tradeify rule set and ENFORCES it server-side on the DEMO
//  simulated account (Phase 1 — no real orders). It reads the ACTIVE account
//  profile (services/accounts.js) for the rule configuration and the live risk
//  state + positions (store) for the current numbers, then reports status and
//  applies breaches.
//
//  Rules modelled (amounts are modelled from Tradeify's published rules as of
//  Nov 2026 — verify in the Tradeify Help Center):
//    • TRAILING MAX DRAWDOWN — HARD breach. Trails the high-water mark (highest
//      realized end-of-day balance). Enforced in real time against net
//      liquidation value (equity + unrealized PnL). Touch = account FAIL: all
//      demo positions flattened, trading halted.
//    • DAILY LOSS LIMIT — SOFT breach. Hitting it ENDS the trading day (entries
//      paused until the next session at 6:00 PM ET). Does not fail the account.
//    • CONSISTENCY — reporting only. biggest-winning-day / total-net-profit must
//      stay at or below the plan's consistency cap for a payout.
//    • 10-SECOND RULE — reporting + per-trade flag. >50% of trades held >10s AND
//      >50% of profit from those >10s trades.
//    • FLATTEN BY 4:45 PM ET — auto-flatten open demo positions at/after the
//      deadline (12:59 PM ET on early-close days handled by marketClock).
//    • SAME-TRADING-DAY RULE (owner-specified) — every trade MUST be closed in
//      the same ET trading day it opened. Any position still open from a prior
//      ET trading day is force-flattened on the next enforcement tick. This is a
//      hard guarantee independent of the 4:45 PM deadline (covers after-hours /
//      weekend / holiday rollovers when the session clock is unavailable).
//    • NO HEDGING — reject opening an opposing position in the same / correlated
//      instrument (NQ <-> MNQ are treated as correlated).
//
//  Nothing here connects to a broker. It operates only on the simulated DEMO
//  book so every rule is demonstrable end-to-end.
// =============================================================================
import { config } from '../config.js';
import { state } from '../store/store.js';
import { getMeta, setMeta } from '../store/db.js';
import { audit } from '../store/audit.js';
import { getActiveAccount, TIERS } from '../services/accounts.js';
import { closeDemoPosition } from './riskManager.js';
import { easternIsoDate } from '../services/marketClock.js';

const TEN_SECONDS_MS = 10_000;

// Instruments treated as correlated for the no-hedging rule (same underlying).
const CORRELATION_GROUPS = [
  ['NQ', 'MNQ', 'QQQ'],               // Nasdaq-100 futures + proxy ETF
];

// ---------------------------------------------------------------------------
//  Small helpers
// ---------------------------------------------------------------------------

/** Rule configuration from the currently ACTIVE account profile. */
export function ruleConfig() {
  const acct = getActiveAccount();
  if (!acct) return null;
  return {
    accountId: acct.id,
    accountLabel: acct.label,
    accountType: acct.type,
    firm: acct.firm,
    plan: acct.plan,
    accountSize: acct.accountSize,
    trailingMaxDrawdown: acct.trailingMaxDrawdown,
    dailyLossLimit: acct.dailyLossLimit,
    consistencyPct: acct.consistencyPct,
    profitTarget: acct.profitTarget,
    flattenByET: acct.flattenByET,
    noHedging: acct.rules?.noHedging ?? true,
    tenSecondRule: acct.rules?.tenSecondRule ?? true,
    minHoldSeconds: config.risk.minHoldSeconds ?? 11,
    tradeCooldownSeconds: config.risk.tradeCooldownSeconds ?? 60,
    modelled: acct.config?.modelled ?? true,
    rulesAsOf: acct.config?.rulesAsOf ?? 'Nov 2026',
    verifyAt: acct.config?.verifyAt ?? 'Tradeify Help Center',
  };
}

/**
 * PROP-AWARE RISK BUDGET — how much a single new trade is allowed to risk so
 * that losing it (at its full stop) stays within the ACTIVE prop account's
 * rules. This is what "risk the same amount it would following prop rules"
 * means in practice: prop firms don't set a per-trade size — they set a daily
 * loss limit and a trailing max drawdown, and a disciplined trader sizes each
 * trade to respect BOTH.
 *
 * Returned fields (all USD):
 *   dailyLimit     — the account's daily loss limit (hard floor for the day)
 *   dayPnl         — today's PnL so far (realized + unrealized; negative = down)
 *   dailyUsed      — how much of the daily loss budget is already spent
 *   dailyRemaining — daily budget still available before the SOFT breach
 *   trailingDD     — the account's trailing max drawdown
 *   trailingRoom   — net-liq distance to the trailing-DD floor (HARD breach)
 *   perTradeTarget — dailyLimit × propRiskFraction (the baseline per-trade risk)
 *   allowedRisk    — min(perTradeTarget, dailyRemaining, trailingRoom), ≥0
 *                    → the $ a new trade may risk right now under prop rules
 *
 * Returns null when no account profile is active (caller falls back to the flat
 * % sizing). Read-only: computes from live state, changes nothing.
 */
export function propRiskBudget() {
  const cfg = ruleConfig();
  if (!cfg || cfg.dailyLossLimit == null) return null;

  const unreal = unrealizedTotal();
  const dayPnl = (state.risk.equity - state.risk.startOfDayEquity) + unreal;
  const dailyUsed = dayPnl < 0 ? -dayPnl : 0;
  const dailyRemaining = Math.max(0, cfg.dailyLossLimit - dailyUsed);

  // Trailing-drawdown room: net-liq must stay above (HWM − trailingMaxDrawdown).
  const floor = (highWaterMark() || 0) - (cfg.trailingMaxDrawdown ?? Infinity);
  const trailingRoom = cfg.trailingMaxDrawdown != null
    ? Math.max(0, netLiq() - floor)
    : Infinity;

  const perTradeTarget = cfg.dailyLossLimit * (config.risk.propRiskFraction ?? 0.33);
  const allowedRisk = Math.max(0, Math.min(perTradeTarget, dailyRemaining, trailingRoom));

  return {
    accountLabel: cfg.accountLabel,
    dailyLimit: cfg.dailyLossLimit,
    dayPnl: +dayPnl.toFixed(2),
    dailyUsed: +dailyUsed.toFixed(2),
    dailyRemaining: +dailyRemaining.toFixed(2),
    trailingDD: cfg.trailingMaxDrawdown ?? null,
    trailingRoom: Number.isFinite(trailingRoom) ? +trailingRoom.toFixed(2) : null,
    perTradeTarget: +perTradeTarget.toFixed(2),
    allowedRisk: +allowedRisk.toFixed(2),
    propRiskFraction: config.risk.propRiskFraction ?? 0.33,
  };
}

/** Sum of unrealized PnL across open demo positions. */
function unrealizedTotal() {
  return state.positions
    .filter((p) => p.status === 'open')
    .reduce((s, p) => s + (p.unrealizedPnl || 0), 0);
}

/** Net liquidation value = realized equity + unrealized PnL. */
function netLiq() {
  return state.risk.equity + unrealizedTotal();
}

/** The high-water mark (highest realized equity seen). Persisted in meta. */
function highWaterMark() {
  const stored = Number(getMeta('propHwm'));
  if (Number.isFinite(stored) && stored > 0) return stored;
  // First call: seed from the greater of account size / current equity.
  const seed = Math.max(state.risk.equity || 0, state.risk.startOfDayEquity || 0);
  setMeta('propHwm', seed);
  return seed;
}

/** Raise the HWM when realized equity makes a new high. Call after closes. */
export function updateHighWaterMark() {
  const eq = state.risk.equity;
  if (eq > highWaterMark()) setMeta('propHwm', eq);
}

/** Which correlation group a symbol belongs to (or [symbol] if standalone). */
function correlatedWith(symbol) {
  const up = String(symbol || '').toUpperCase();
  for (const g of CORRELATION_GROUPS) if (g.includes(up)) return g;
  return [up];
}

// ---------------------------------------------------------------------------
//  Trade-frequency guards (ENFORCED) — anti-HFT cooldown + minimum hold.
//
//  Two distinct, enforced guards (NOT the reporting-only 10-second rule above):
//    • COOLDOWN  — a minimum number of seconds between successive ENTRIES, so the
//      system cannot fire trades in rapid succession (high-frequency trading).
//      Measured from the most recent entry (max openedAt across all positions).
//      Enforced as a BLOCK in preTradeCheck() — the single entry gate.
//    • MIN HOLD  — every trade must stay open at least minHoldSeconds before a
//      discretionary stop-loss / take-profit exit may close it. Enforced in the
//      demo tick() close loop. IMPORTANT: compliance/safety flattens
//      (flatten-by-deadline, same-trading-day, trailing-DD HARD breach) OVERRIDE
//      min-hold and are NOT gated — those live in enforceFlatten/enforceRealtime,
//      so gating only tick()'s stop/TP path keeps that override intact.
// ---------------------------------------------------------------------------

/** Epoch-ms of the most recent ENTRY across all positions (0 if none). */
function lastEntryAtMs() {
  let latest = 0;
  for (const p of state.positions) {
    if (!p.openedAt) continue;
    const t = new Date(p.openedAt).getTime();
    if (Number.isFinite(t) && t > latest) latest = t;
  }
  return latest;
}

/** Cooldown status for the anti-HFT between-entries guard. */
export function cooldownStatus() {
  const cooldownSeconds = config.risk.tradeCooldownSeconds ?? 60;
  const last = lastEntryAtMs();
  if (!last) {
    return { cooldownSeconds, lastEntryAt: null, elapsedSec: null, remainingSec: 0, ok: true };
  }
  const elapsedSec = (Date.now() - last) / 1000;
  const remainingSec = Math.max(0, Math.ceil(cooldownSeconds - elapsedSec));
  return {
    cooldownSeconds,
    lastEntryAt: new Date(last).toISOString(),
    elapsedSec: +elapsedSec.toFixed(1),
    remainingSec,
    ok: remainingSec <= 0,
  };
}

/** True once a position has been open long enough for a discretionary exit. */
export function holdOk(pos) {
  const minHoldSeconds = config.risk.minHoldSeconds ?? 11;
  if (!pos || !pos.openedAt) return true; // fail-open only on missing data (can't age-gate)
  const ageSec = (Date.now() - new Date(pos.openedAt).getTime()) / 1000;
  return ageSec >= minHoldSeconds;
}

/** Seconds a position still has to wait before min-hold is satisfied (0 if met). */
export function minHoldRemainingSec(pos) {
  const minHoldSeconds = config.risk.minHoldSeconds ?? 11;
  if (!pos || !pos.openedAt) return 0;
  const ageSec = (Date.now() - new Date(pos.openedAt).getTime()) / 1000;
  return Math.max(0, +(minHoldSeconds - ageSec).toFixed(1));
}

/** Trades (closed positions) grouped into per-ET-day net PnL for consistency. */
function perDayProfit() {
  const byDay = new Map();
  for (const p of state.positions) {
    if (p.status !== 'closed' || p.closedAt == null) continue;
    const day = new Date(p.closedAt).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
    byDay.set(day, (byDay.get(day) || 0) + (p.pnl || 0));
  }
  return byDay;
}

// ---------------------------------------------------------------------------
//  Two-loss daily stop (ENFORCED, SOFT) — owner-specified.
//  If config.risk.maxLossesPerDay trades close as LOSSES in the current ET
//  trading day, entries are paused for the rest of that day (resume next
//  session, 6:00 PM ET). The account is NOT failed. Counts REAL closed demo
//  trades (pnl < 0) whose closedAt falls in today's ET calendar day.
// ---------------------------------------------------------------------------

/** Number of LOSING closed demo trades in the current ET trading day. */
function lossesTodayCount() {
  const today = easternIsoDate(new Date());
  let n = 0;
  for (const p of state.positions) {
    if (p.status !== 'closed' || p.closedAt == null) continue;
    if ((p.pnl || 0) >= 0) continue;
    if (easternIsoDate(new Date(p.closedAt)) === today) n += 1;
  }
  return n;
}

/** Two-loss daily-stop status (read-only). */
export function lossStopStatus() {
  const max = config.risk.maxLossesPerDay ?? 0;
  const enabled = max > 0;
  const lossesToday = enabled ? lossesTodayCount() : 0;
  return {
    enabled,
    maxLossesPerDay: max,
    lossesToday,
    breached: enabled && lossesToday >= max,
    severity: 'SOFT',
  };
}

// ---------------------------------------------------------------------------
//  10-second rule stats (reporting + per-trade flags)
// ---------------------------------------------------------------------------
function tenSecondStats() {
  const closed = state.positions.filter((p) => p.status === 'closed' && p.openedAt && p.closedAt);
  const total = closed.length;
  const flags = [];
  let over10 = 0;
  let profitOver10 = 0;
  let totalProfit = 0;
  for (const p of closed) {
    const holdMs = new Date(p.closedAt) - new Date(p.openedAt);
    const isOver10 = holdMs >= TEN_SECONDS_MS;
    if (isOver10) { over10 += 1; if ((p.pnl || 0) > 0) profitOver10 += p.pnl; }
    else {
      flags.push({ id: p.id, symbol: p.symbol, holdSeconds: +(holdMs / 1000).toFixed(1), pnl: p.pnl });
    }
    if ((p.pnl || 0) > 0) totalProfit += p.pnl;
  }
  const pctTradesOver10 = total ? over10 / total : 1;
  const pctProfitOver10 = totalProfit > 0 ? profitOver10 / totalProfit : 1;
  const ok = pctTradesOver10 >= 0.5 && pctProfitOver10 >= 0.5;
  return {
    totalTrades: total,
    tradesOver10s: over10,
    pctTradesOver10s: +(pctTradesOver10 * 100).toFixed(1),
    pctProfitFromOver10s: +(pctProfitOver10 * 100).toFixed(1),
    ok,
    subTenSecondTrades: flags,
    note: total === 0
      ? 'No closed trades yet — 10-second rule not yet applicable.'
      : (ok ? 'Passing the 10-second rule.' : 'FLAG: too many sub-10s trades or too much profit from them.'),
  };
}

// ---------------------------------------------------------------------------
//  Consistency stats (reporting only)
// ---------------------------------------------------------------------------
function consistencyStats(cfg) {
  const byDay = perDayProfit();
  let totalNet = 0;
  let biggestDay = 0;
  for (const v of byDay.values()) {
    totalNet += v;
    if (v > biggestDay) biggestDay = v;
  }
  const cap = cfg.consistencyPct; // may be null (no rule, e.g. funded Select)
  const ratio = totalNet > 0 ? biggestDay / totalNet : 0;
  const eligible = cap == null ? true : (totalNet <= 0 ? false : ratio <= cap);
  return {
    applicable: cap != null,
    capPct: cap == null ? null : +(cap * 100).toFixed(0),
    biggestWinningDay: +biggestDay.toFixed(2),
    totalNetProfit: +totalNet.toFixed(2),
    biggestDayPct: totalNet > 0 ? +(ratio * 100).toFixed(1) : 0,
    payoutEligible: eligible,
    note: cap == null
      ? 'No consistency rule on this profile.'
      : (totalNet <= 0
        ? 'No net profit yet — consistency not yet applicable.'
        : (eligible
          ? `OK: biggest day is ${(ratio * 100).toFixed(1)}% of total (cap ${(cap * 100).toFixed(0)}%).`
          : `NOT payout-eligible: biggest day ${(ratio * 100).toFixed(1)}% exceeds ${(cap * 100).toFixed(0)}% cap.`)),
  };
}

// ---------------------------------------------------------------------------
//  Full live rule status (read-only snapshot for UI / gate / route)
// ---------------------------------------------------------------------------
export function evaluateRules() {
  const cfg = ruleConfig();
  if (!cfg) return { ok: false, error: 'No active account profile.' };

  const hwm = highWaterMark();
  const nl = netLiq();
  const unreal = unrealizedTotal();
  const trailingFloor = hwm - (cfg.trailingMaxDrawdown || 0);
  const trailingCushion = nl - trailingFloor;
  const trailingBreached = cfg.trailingMaxDrawdown != null && nl <= trailingFloor;

  const dayPnl = (state.risk.equity - state.risk.startOfDayEquity) + unreal;
  const dllRemaining = cfg.dailyLossLimit == null ? null : cfg.dailyLossLimit + dayPnl; // dayPnl is negative when losing
  const dllBreached = cfg.dailyLossLimit != null && dayPnl <= -cfg.dailyLossLimit;

  const ten = cfg.tenSecondRule ? tenSecondStats() : { applicable: false, ok: true, note: '10-second rule off.' };
  const consistency = consistencyStats(cfg);

  // Open-position hedging snapshot.
  const openSides = state.positions
    .filter((p) => p.status === 'open')
    .map((p) => ({ symbol: p.symbol, side: p.side }));

  return {
    ok: true,
    account: {
      id: cfg.accountId, label: cfg.accountLabel, type: cfg.accountType,
      firm: cfg.firm, plan: cfg.plan, size: cfg.accountSize,
    },
    // Make it explicit that risk RECOGNIZES the active account size: the daily
    // loss limit + trailing max drawdown below are derived from THIS size's tier,
    // so switching the active account size recomputes them. `tierMatch` flags any
    // profile whose limits were manually overridden away from the size tier.
    riskTier: (() => {
      const tier = TIERS[cfg.accountSize] || null;
      return {
        activeAccountSize: cfg.accountSize,
        source: 'active account size → size-based risk tier',
        dailyLossLimit: cfg.dailyLossLimit,
        trailingMaxDrawdown: cfg.trailingMaxDrawdown,
        tierDailyLossLimit: tier ? tier.dailyLossLimit : null,
        tierTrailingMaxDrawdown: tier ? tier.trailingMaxDrawdown : null,
        tierMatch: tier
          ? (tier.dailyLossLimit === cfg.dailyLossLimit
             && tier.trailingMaxDrawdown === cfg.trailingMaxDrawdown)
          : null,
        note: `Risk recognizes the ACTIVE account size ($${(cfg.accountSize / 1000)}k): `
          + `daily loss limit $${cfg.dailyLossLimit} and trailing max drawdown $${cfg.trailingMaxDrawdown} `
          + 'are derived from that size. Changing the active account/size recomputes both.',
      };
    })(),
    modelled: cfg.modelled, rulesAsOf: cfg.rulesAsOf, verifyAt: cfg.verifyAt,
    netLiq: +nl.toFixed(2),
    equity: +state.risk.equity.toFixed(2),
    unrealized: +unreal.toFixed(2),
    halted: state.risk.halted,
    haltReason: state.risk.haltReason,
    trailingDrawdown: {
      limit: cfg.trailingMaxDrawdown,
      highWaterMark: +hwm.toFixed(2),
      floor: +trailingFloor.toFixed(2),
      cushion: +trailingCushion.toFixed(2),
      breached: trailingBreached,
      severity: 'HARD',
      note: trailingBreached
        ? 'HARD BREACH: net-liq touched the trailing drawdown floor — account failed.'
        : `Cushion $${trailingCushion.toFixed(0)} above the trailing floor.`,
    },
    dailyLossLimit: {
      limit: cfg.dailyLossLimit,
      dayPnl: +dayPnl.toFixed(2),
      remaining: dllRemaining == null ? null : +dllRemaining.toFixed(2),
      breached: dllBreached,
      severity: 'SOFT',
      note: cfg.dailyLossLimit == null
        ? 'No daily loss limit on this profile.'
        : (dllBreached
          ? 'SOFT BREACH: daily loss limit hit — entries paused until the next session (6:00 PM ET).'
          : `$${(dllRemaining ?? 0).toFixed(0)} of daily loss budget remaining.`),
    },
    consistency,
    tenSecondRule: ten,
    lossStop: (() => {
      const ls = lossStopStatus();
      return {
        ...ls,
        note: !ls.enabled
          ? 'Two-loss daily stop disabled.'
          : (ls.breached
            ? `SOFT STOP: ${ls.lossesToday} losing trade(s) today — entries paused for the rest of the ET day (resume next session, 6:00 PM ET).`
            : `${ls.lossesToday}/${ls.maxLossesPerDay} losing trades today; entries stop for the day at ${ls.maxLossesPerDay}.`),
      };
    })(),
    flatten: {
      byET: cfg.flattenByET,
      note: `All positions auto-flattened at ${cfg.flattenByET} ET.`,
      sameTradingDay: true,
      sameTradingDayNote: 'Every trade must be closed in the same ET trading day it opened; any position still open from a prior trading day is force-flattened.',
    },
    noHedging: { enabled: cfg.noHedging, openPositions: openSides },
    frequencyGuards: (() => {
      const cd = cooldownStatus();
      const minHoldSeconds = config.risk.minHoldSeconds ?? 11;
      // Youngest open position: how long until a discretionary exit is allowed.
      const open = state.positions.filter((p) => p.status === 'open' && p.openedAt);
      let youngestRemaining = 0;
      for (const p of open) {
        const r = minHoldRemainingSec(p);
        if (r > youngestRemaining) youngestRemaining = r;
      }
      return {
        enforced: true,
        severity: 'ENFORCED',
        cooldownSeconds: cd.cooldownSeconds,
        cooldownRemainingSec: cd.remainingSec,
        cooldownOk: cd.ok,
        lastEntryAt: cd.lastEntryAt,
        minHoldSeconds,
        openPositions: open.length,
        minHoldRemainingSec: youngestRemaining,
        note: cd.ok
          ? `Ready: ${cd.cooldownSeconds}s anti-HFT cooldown clear; each trade held ≥ ${minHoldSeconds}s before a stop/TP exit.`
          : `Cooldown: ${cd.remainingSec}s until the next entry is allowed (anti-HFT ${cd.cooldownSeconds}s between trades).`,
        overrideNote: 'Compliance/safety flattens (deadline, same-trading-day, trailing-DD breach) override the minimum hold.',
      };
    })(),
  };
}

// ---------------------------------------------------------------------------
//  Pre-trade check — called by the approval gate & before opening a demo trade.
//  Returns { ok, blocks:[], warnings:[], snapshot } so approval is informed.
// ---------------------------------------------------------------------------
export function preTradeCheck({ side = 'long', symbol, riskAmount = 0 } = {}) {
  const status = evaluateRules();
  if (!status.ok) return { ok: true, blocks: [], warnings: [], snapshot: null };

  const blocks = [];
  const warnings = [];

  // Already failed / halted?
  if (status.trailingDrawdown.breached) {
    blocks.push('Trailing max drawdown already breached (account failed) — no new trades.');
  }
  if (status.dailyLossLimit.breached) {
    blocks.push('Daily loss limit hit (soft breach) — entries paused until the next session.');
  }

  // No-hedging: block an opposing side in a correlated instrument.
  if (status.noHedging.enabled && symbol) {
    const group = correlatedWith(symbol);
    for (const pos of status.noHedging.openPositions) {
      if (group.includes(String(pos.symbol).toUpperCase()) && pos.side !== side) {
        blocks.push(`No-hedging: an open ${pos.side.toUpperCase()} ${pos.symbol} conflicts with a new ${side.toUpperCase()} ${symbol}.`);
      }
    }
  }

  // Two-loss daily stop: once the day's losing-trade count hits the limit, no
  // more entries until the next session.
  if (status.lossStop && status.lossStop.breached) {
    blocks.push(`Two-loss daily stop: ${status.lossStop.lossesToday} losing trade(s) today (limit ${status.lossStop.maxLossesPerDay}) — entries paused until the next session (6:00 PM ET).`);
  }

  // Anti-HFT cooldown: block a new entry until enough time has passed since the
  // most recent entry. Prevents firing trades in rapid succession.
  const cd = cooldownStatus();
  if (!cd.ok) {
    blocks.push(`Cooldown: wait ${cd.remainingSec}s before the next entry (anti-HFT, ${cd.cooldownSeconds}s minimum between trades).`);
  }

  // Risk-vs-remaining-budget warnings (informational for the gate).
  if (status.dailyLossLimit.limit != null && riskAmount > 0) {
    const rem = status.dailyLossLimit.remaining ?? 0;
    if (riskAmount > rem) {
      warnings.push(`This trade risks $${riskAmount.toFixed(0)} but only $${rem.toFixed(0)} of the daily loss limit remains.`);
    }
  }
  if (status.trailingDrawdown.limit != null && riskAmount > 0) {
    if (riskAmount > status.trailingDrawdown.cushion) {
      warnings.push(`This trade risks $${riskAmount.toFixed(0)} but the trailing-drawdown cushion is only $${status.trailingDrawdown.cushion.toFixed(0)}.`);
    }
  }
  if (!status.consistency.payoutEligible && status.consistency.applicable) {
    warnings.push(`Consistency: ${status.consistency.note}`);
  }

  return { ok: blocks.length === 0, blocks, warnings, snapshot: status };
}

// ---------------------------------------------------------------------------
//  Real-time enforcement — called from the demo tick after mark-to-market.
//  Applies the HARD trailing-drawdown breach and the SOFT daily-loss breach.
// ---------------------------------------------------------------------------
export function enforceRealtime() {
  const cfg = ruleConfig();
  if (!cfg) return [];
  const events = [];

  // Keep the HWM current with realized gains.
  updateHighWaterMark();

  const unreal = unrealizedTotal();
  const nl = state.risk.equity + unreal;
  const hwm = highWaterMark();

  // --- HARD: trailing max drawdown -------------------------------------
  if (cfg.trailingMaxDrawdown != null && !trailingAlreadyFailed()) {
    const floor = hwm - cfg.trailingMaxDrawdown;
    if (nl <= floor) {
      const closed = flattenAll('trailing-drawdown-HARD-breach');
      state.risk.halted = true;
      state.risk.haltReason = 'trailing-drawdown-FAIL';
      state.risk.agentsEnabled = false;
      setMeta('propTrailingFailed', '1');
      const line = `TRAILING MAX DRAWDOWN HARD BREACH: net-liq $${nl.toFixed(0)} <= floor $${floor.toFixed(0)} `
        + `(HWM $${hwm.toFixed(0)} − $${cfg.trailingMaxDrawdown}). Account FAILED; ${closed} position(s) flattened.`;
      audit('propRules', line, { netLiq: +nl.toFixed(2), floor: +floor.toFixed(2), hwm: +hwm.toFixed(2) }, 'propRules');
      events.push({ rule: 'trailingDrawdown', severity: 'HARD', message: line });
    }
  }

  // --- SOFT: daily loss limit ------------------------------------------
  if (cfg.dailyLossLimit != null) {
    const dayPnl = (state.risk.equity - state.risk.startOfDayEquity) + unreal;
    if (dayPnl <= -cfg.dailyLossLimit && state.risk.haltReason !== 'prop-daily-loss-soft'
        && state.risk.haltReason !== 'trailing-drawdown-FAIL') {
      state.risk.halted = true;
      state.risk.haltReason = 'prop-daily-loss-soft';
      const line = `DAILY LOSS LIMIT SOFT BREACH: day PnL $${dayPnl.toFixed(0)} <= −$${cfg.dailyLossLimit}. `
        + 'Entries paused until the next session (6:00 PM ET). Account not failed.';
      audit('propRules', line, { dayPnl: +dayPnl.toFixed(2), limit: cfg.dailyLossLimit }, 'propRules');
      events.push({ rule: 'dailyLossLimit', severity: 'SOFT', message: line });
    }
  }

  // --- SOFT: two-loss daily stop ---------------------------------------
  {
    const ls = lossStopStatus();
    const higherHalt = state.risk.haltReason === 'trailing-drawdown-FAIL'
      || state.risk.haltReason === 'prop-daily-loss-soft'
      || state.risk.haltReason === 'daily-loss-limit';
    if (ls.enabled && ls.breached && !higherHalt
        && state.risk.haltReason !== 'two-loss-daily-stop') {
      state.risk.halted = true;
      state.risk.haltReason = 'two-loss-daily-stop';
      const line = `TWO-LOSS DAILY STOP: ${ls.lossesToday} losing trades today (limit ${ls.maxLossesPerDay}). `
        + 'Entries paused until the next session (6:00 PM ET). Account not failed.';
      audit('propRules', line, { lossesToday: ls.lossesToday, max: ls.maxLossesPerDay }, 'propRules');
      events.push({ rule: 'twoLossDailyStop', severity: 'SOFT', message: line });
    }
    // Auto-clear when the ET day rolls over (count resets) and this was the halt.
    if (state.risk.haltReason === 'two-loss-daily-stop' && !ls.breached) {
      state.risk.halted = false;
      state.risk.haltReason = null;
      audit('propRules', 'Two-loss daily stop cleared — new ET trading day.', {}, 'propRules');
      events.push({ rule: 'twoLossDailyStop', severity: 'INFO', message: 'Two-loss daily stop cleared (new ET trading day).' });
    }
  }

  return events;
}

/** Has the trailing drawdown already failed this account? (persisted) */
function trailingAlreadyFailed() {
  return getMeta('propTrailingFailed') === '1';
}

// ---------------------------------------------------------------------------
//  Flatten-by-deadline — called from the watch loop with the current session.
//  Auto-flattens open demo positions at/after the flatten time.
// ---------------------------------------------------------------------------
export function enforceFlatten(session, opts = {}) {
  const openCount = state.positions.filter((p) => p.status === 'open').length;
  if (openCount === 0) return { flattened: 0 };

  // --- Trigger 1: news-guard no-trade window requires flat (skill Step 1) ----
  // "Have no open trades. Flatten every position ... by window_start." When the
  // watch loop passes a blocking news-guard result, flatten regardless of the
  // 16:45 deadline. Basis is ILLUSTRATIVE/APPROXIMATE (not a real red-folder feed).
  const ng = opts.newsGuard || null;
  if (ng && ng.flattenRequired) {
    const closed = flattenAll('news-guard-flatten');
    if (closed > 0) {
      const line = `NEWS-GUARD FLATTEN: auto-flattened ${closed} open demo position(s) — inside the no-trade window `
        + `${ng.window ? `${ng.window.startET}–${ng.window.endET}` : '(fail-closed)'}. Basis: ${ng.basis || 'ILLUSTRATIVE/APPROXIMATE'}.`;
      audit('news-guard', line, { window: ng.window, closed, source: ng.basis }, 'news-guard');
      return { flattened: closed, reason: 'news-guard' };
    }
  }

  // --- Trigger 2: SAME-TRADING-DAY rule (owner-specified) --------------------
  // Hard guarantee that no demo position survives into a new trading day: every
  // trade MUST be closed in the same ET trading day it was opened. We compare
  // the position's openedAt ET calendar date to the current ET calendar date and
  // force-flatten any that have rolled over. This runs regardless of session
  // info (unlike the deadline trigger below), so it still fires on weekends /
  // holidays / after-hours when `session` may be null.
  const todayET = easternIsoDate(new Date());
  const rolledOver = state.positions.filter(
    (p) => p.status === 'open' && p.openedAt && easternIsoDate(new Date(p.openedAt)) !== todayET,
  );
  if (rolledOver.length > 0) {
    let n = 0;
    for (const p of rolledOver) {
      const px = p.lastPrice ?? p.entry;
      const r = closeDemoPosition(p.id, px, 'same-trading-day-rule');
      if (r.ok) n += 1;
    }
    if (n > 0) {
      const line = `SAME-TRADING-DAY RULE: force-flattened ${n} demo position(s) that were still open from a prior ET trading day (opened date ≠ ${todayET}).`;
      audit('propRules', line, { closed: n, todayET }, 'propRules');
      return { flattened: n, reason: 'same-trading-day' };
    }
  }

  // --- Trigger 3 (existing): flatten-by deadline (e.g. 16:45 ET) -------------
  if (!session) return { flattened: 0 };
  // marketClock exposes minutesToFlatten (<=0 means we're past the deadline)
  // and isOpen. Only act when there are open positions and the deadline passed.
  const past = session.minutesToFlatten != null && session.minutesToFlatten <= 0;
  if (!past) return { flattened: 0 };

  const closed = flattenAll('flatten-by-deadline');
  const line = `FLATTEN-BY-${session.flattenByET || '16:45'} ET: auto-flattened ${closed} open demo position(s) at the deadline.`;
  audit('propRules', line, { flattenByET: session.flattenByET, closed }, 'propRules');
  return { flattened: closed, reason: 'deadline' };
}

/** Close every open demo position at its last mark (or entry if unmarked). */
function flattenAll(reason) {
  const open = state.positions.filter((p) => p.status === 'open');
  let n = 0;
  for (const p of open) {
    const px = p.lastPrice ?? p.entry;
    const r = closeDemoPosition(p.id, px, reason);
    if (r.ok) n += 1;
  }
  return n;
}

/**
 * Reset the prop-rule state for a fresh demo run (clears HWM + fail flag and
 * the soft-breach halt). Used by the "reset" control so the engine can be
 * demonstrated repeatedly.
 */
export function resetPropRules() {
  setMeta('propHwm', Math.max(state.risk.equity || 0, state.risk.startOfDayEquity || 0));
  setMeta('propTrailingFailed', '0');
  if (state.risk.haltReason === 'prop-daily-loss-soft' || state.risk.haltReason === 'trailing-drawdown-FAIL') {
    state.risk.halted = false;
    state.risk.haltReason = null;
    state.risk.agentsEnabled = true;
  }
  audit('propRules', 'Prop-rule state reset (HWM re-seeded, fail flag cleared).', {}, 'user');
  return evaluateRules();
}
