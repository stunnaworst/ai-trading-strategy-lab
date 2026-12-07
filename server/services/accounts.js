// =============================================================================
//  accounts.js — Account & Prop-Rule PROFILES (D9).  *** CONFIG ONLY ***
//
//  This service manages the account profiles the Lab can model:
//    • DEMO            — the always-on Phase-1 simulated account (active).
//    • PROP_CHALLENGE  — a Tradeify evaluation/challenge profile (config only).
//    • LIVE_FUNDED     — a Tradeify funded profile (config only, locked in P1).
//
//  It stores ONLY rule configuration — NEVER broker credentials. The broker-link
//  fields (Tradovate username / API key) are intentionally DISABLED in the UI
//  and persisted as `null` placeholders so it is obvious nothing is connected.
//
//  Tradeify presets are MODELLED from Tradeify's published rules as of Nov 2026.
//  Verify current numbers in the Tradeify Help Center before relying on them.
//  (Amounts marked "modelled" are representative; the rule LOGIC is what the
//  demo-enforced propRules engine actually uses.)
// =============================================================================
import { loadAccounts, saveAccount, setActiveAccount } from '../store/db.js';
import { nextId } from '../store/store.js';
import { audit } from '../store/audit.js';

// ---------------------------------------------------------------------------
//  Tradeify plan presets (modelled from published rules — verify current).
// ---------------------------------------------------------------------------

// Standard account tiers → profit target (eval) [researched].
export const TIERS = {
  25000: { profitTarget: 1500, trailingMaxDrawdown: 1500, dailyLossLimit: 500 },
  50000: { profitTarget: 3000, trailingMaxDrawdown: 2500, dailyLossLimit: 1100 },
  100000: { profitTarget: 6000, trailingMaxDrawdown: 3500, dailyLossLimit: 2200 }, // DLL modelled
  150000: { profitTarget: 9000, trailingMaxDrawdown: 4500, dailyLossLimit: 3300 }, // DLL modelled
};

// Plan-specific behaviour. consistencyPct is the payout consistency cap
// (biggest single day / total profit must stay at or below it).
export const PLANS = {
  Growth: {
    label: 'Tradeify Growth',
    consistencyEval: 0.35,
    consistencyFunded: 0.35,
    consistencyNote: 'Growth: 35% consistency rule for payout eligibility.',
  },
  Lightning: {
    label: 'Tradeify Lightning',
    // Tiered by payout number for accounts purchased after Sept 2025.
    consistencyTiers: [0.20, 0.25, 0.30],
    consistencyEval: 0.20,
    consistencyFunded: 0.20,
    consistencyNote: 'Lightning: tiered consistency — 20% (1st payout) → 25% (2nd) → 30% (3rd+).',
  },
  Select: {
    label: 'Tradeify Select',
    consistencyEval: 0.30,
    consistencyFunded: null, // no consistency rule on FUNDED Select
    consistencyNote: 'Select: ~30% consistency during evaluation; NONE on funded Select.',
  },
};

// The behavioural rules that apply to every Tradeify profile (researched text).
export const TRADEIFY_RULES = {
  noHedging: true,
  noHedgingText:
    'No hedging: cannot hold opposing (long AND short) positions in the same or correlated '
    + 'instruments across any owned accounts.',
  tenSecondRule: true,
  tenSecondText:
    '10-second rule: over 50% of total trades must be held longer than 10 seconds, AND over '
    + '50% of total profit must come from those >10s trades.',
  flattenByET: '16:45',
  flattenText:
    'Flatten by 4:45 PM ET on regular days (12:59 PM ET on early-close holidays); no positions held overnight.',
  minTradesPerWeek: 1,
  minTradesText: 'At least one trade per week (Mon–Fri) to keep the account active.',
  noHFT: true,
  exclusive: true,
  soleOwnership: true,
  trailingDrawdownText:
    'End-of-day trailing max drawdown: trails the highest end-of-day balance (HWM); enforced in '
    + 'real time against net liquidation value INCLUDING unrealized PnL. Touching it = immediate '
    + 'account failure (HARD breach).',
  dailyLossText:
    'Daily loss limit: SOFT breach — hitting it ends the trading day (pause entries until the next '
    + 'session at 6:00 PM ET). Does not fail the account.',
};

// Disabled broker-link fields (Phase 1 — shown greyed out, never collected).
function disabledBrokerConfig() {
  return {
    brokerLinkEnabled: false,
    broker: 'Tradovate (via NinjaTrader)',
    tradovateUsername: null,   // DISABLED in Phase 1
    tradovateApiKey: null,     // NEVER stored — placeholder only
    note: 'Broker linking is disabled in Phase 1. No credentials are collected or stored. '
        + 'NinjaTrader↔Tradeify connects only through Tradovate, and the Tradovate API is '
        + 'available on FUNDED accounts only (not during Tradeify evaluation/sim-funded).',
  };
}

/**
 * Build a Tradeify account profile from a plan + size + type.
 * @param {'Growth'|'Lightning'|'Select'} plan
 * @param {number} size  one of TIERS keys
 * @param {'PROP_CHALLENGE'|'LIVE_FUNDED'} type
 */
export function buildTradeifyProfile(plan, size, type, label) {
  const tier = TIERS[size] || TIERS[50000];
  const p = PLANS[plan] || PLANS.Growth;
  const funded = type === 'LIVE_FUNDED';
  const consistencyPct = funded ? p.consistencyFunded : p.consistencyEval;
  return {
    id: nextId('acct'),
    label: label || `${p.label} ${type === 'LIVE_FUNDED' ? 'Funded' : 'Challenge'} $${(size / 1000)}k`,
    type,
    firm: 'Tradeify',
    plan,
    accountSize: size,
    trailingMaxDrawdown: tier.trailingMaxDrawdown,
    dailyLossLimit: tier.dailyLossLimit,
    consistencyPct,
    profitTarget: funded ? null : tier.profitTarget,
    flattenByET: TRADEIFY_RULES.flattenByET,
    rules: {
      noHedging: TRADEIFY_RULES.noHedging,
      tenSecondRule: TRADEIFY_RULES.tenSecondRule,
      minTradesPerWeek: TRADEIFY_RULES.minTradesPerWeek,
      noHFT: TRADEIFY_RULES.noHFT,
      exclusive: TRADEIFY_RULES.exclusive,
      soleOwnership: TRADEIFY_RULES.soleOwnership,
      consistencyNote: p.consistencyNote,
      consistencyTiers: p.consistencyTiers || null,
    },
    config: {
      instruments: ['NQ (E-mini Nasdaq-100)', 'MNQ (Micro E-mini Nasdaq-100)'],
      modelled: true,
      rulesAsOf: 'Nov 2026',
      verifyAt: 'Tradeify Help Center',
      ...disabledBrokerConfig(),
    },
    active: false,
    status: funded ? 'locked' : 'configured',
    createdAt: new Date().toISOString(),
  };
}

/** The always-on DEMO profile (Phase-1 simulated account; the active default). */
function demoProfile() {
  return {
    id: nextId('acct'),
    label: 'DEMO — simulated $100k (Phase 1)',
    type: 'DEMO',
    firm: 'none',
    plan: null,
    accountSize: 100000,
    // DEMO uses prop-style guardrails so the engine is demonstrable end-to-end.
    trailingMaxDrawdown: 3500,
    dailyLossLimit: 2200,
    consistencyPct: 0.35,
    profitTarget: null,
    flattenByET: TRADEIFY_RULES.flattenByET,
    rules: {
      noHedging: true, tenSecondRule: true, minTradesPerWeek: 0,
      noHFT: true, exclusive: false, soleOwnership: true,
      consistencyNote: 'DEMO mirrors Tradeify Growth guardrails so every prop rule is demonstrable.',
      consistencyTiers: null,
    },
    config: {
      instruments: ['NQ', 'MNQ', 'NASDAQ equities (demo)'],
      modelled: true, rulesAsOf: 'Nov 2026', verifyAt: 'Tradeify Help Center',
      brokerLinkEnabled: false, broker: 'none (simulated)', tradovateUsername: null, tradovateApiKey: null,
      note: 'DEMO places NO real orders. Prop rules are enforced server-side on simulated trades.',
    },
    active: true,
    status: 'active',
    createdAt: new Date().toISOString(),
  };
}

// ---------------------------------------------------------------------------
//  Seed the three starter profiles on first boot (idempotent).
// ---------------------------------------------------------------------------
export function ensureSeedAccounts() {
  const existing = loadAccounts();
  if (existing.length) return existing;

  const demo = demoProfile();
  const challenge = buildTradeifyProfile('Growth', 50000, 'PROP_CHALLENGE',
    'Tradeify Growth Challenge $50k (EVAL)');
  const funded = buildTradeifyProfile('Select', 100000, 'LIVE_FUNDED',
    'Tradeify Select Funded $100k (LOCKED — Phase 1)');

  for (const a of [demo, challenge, funded]) saveAccount(a);
  setActiveAccount(demo.id);
  audit('accounts', 'Seeded account profiles: DEMO (active), Tradeify Growth Challenge, Tradeify Select Funded (locked).',
    { count: 3 }, 'system');
  return loadAccounts();
}

/** List all profiles. */
export function listAccounts() {
  return loadAccounts();
}

/** The currently active profile (the one the demo enforces). */
export function getActiveAccount() {
  const all = loadAccounts();
  return all.find((a) => a.active) || all.find((a) => a.type === 'DEMO') || all[0] || null;
}

/**
 * Activate a profile for demo enforcement. In Phase 1 only DEMO and
 * PROP_CHALLENGE profiles may be activated (LIVE_FUNDED stays locked — no live
 * trading in Phase 1). Returns the newly active account.
 */
export function activateAccount(id) {
  const all = loadAccounts();
  const target = all.find((a) => a.id === id);
  if (!target) throw new Error('Account not found');
  if (target.type === 'LIVE_FUNDED') {
    throw new Error('LIVE funded profiles are locked in Phase 1 (no live trading). Configure only.');
  }
  setActiveAccount(id);
  // reflect active flag in the row too
  for (const a of all) { a.active = a.id === id; saveAccount(a); }
  audit('accounts', `Active account switched to "${target.label}" (${target.type}).`, { id }, 'user');
  return getActiveAccount();
}

/**
 * Create or update a Tradeify profile from UI config (CONFIG ONLY — no creds).
 * Accepts { id?, type, plan, accountSize, label } and recomputes rule fields
 * from the presets so the numbers stay internally consistent.
 */
export function upsertTradeifyProfile(input) {
  const { id, type, plan = 'Growth', accountSize = 50000, label } = input;
  const built = buildTradeifyProfile(plan, Number(accountSize), type, label);
  if (id) built.id = id;                 // keep id on update
  // Allow explicit overrides of the modelled numbers if the user edited them.
  for (const k of ['trailingMaxDrawdown', 'dailyLossLimit', 'consistencyPct', 'profitTarget']) {
    if (input[k] != null && input[k] !== '') built[k] = Number(input[k]);
  }
  saveAccount(built);
  audit('accounts', `${id ? 'Updated' : 'Created'} ${built.label} (config only — no credentials).`,
    { id: built.id, type: built.type, plan: built.plan, size: built.accountSize }, 'user');
  return loadAccounts().find((a) => a.id === built.id);
}
