// =============================================================================
//  accounts.js — whose rules the demo follows.
//
//    DEMO            built in: Tradeify's published Growth 100K challenge rules
//    PROP_CHALLENGE  added by the admin, who types in every rule; can be used on
//                    the demo for practice
//    LIVE_FUNDED     added the same way; saved only. It stays locked: the lab
//                    cannot send real orders.
//
//  Nothing is pre-filled for a challenge or live account: plans differ and firms
//  change their numbers, so the rules must come from the user's own dashboard.
//  No broker credentials are ever asked for or stored.
// =============================================================================
import { loadAccounts, saveAccount, setActiveAccount, getMeta, setMeta } from '../store/db.js';
import { nextId } from '../store/store.js';
import { audit } from '../store/audit.js';

// Tradeify Growth 100K, evaluation stage, as published at help.tradeify.co
// (checked 29 December 2026).
const DEMO_RULES = {
  label: 'Demo: 100K challenge rules',
  type: 'DEMO',
  firm: 'Tradeify rules (practice)',
  plan: 'Growth',
  accountSize: 100000,
  profitTarget: 6000,
  trailingMaxDrawdown: 3500,
  dailyLossLimit: 2500,
  consistencyPct: null,
  flattenByET: '16:45',
  rules: { noHedging: true, tenSecondRule: true },
  config: {
    drawdownType: 'END_OF_DAY', maxMinis: 8, maxMicros: 80, rulesVersion: 2,
    source: 'Tradeify Growth 100K challenge, published rules checked 29 Dec 2026. Verify in your own dashboard before a real challenge.',
  },
};

/** Create the demo account, or bring an older one up to the current rules. */
export function ensureDemoAccount() {
  const all = loadAccounts();
  let demo = all.find((a) => a.type === 'DEMO');
  if (demo?.config?.rulesVersion !== DEMO_RULES.config.rulesVersion) {
    demo = { ...DEMO_RULES, id: demo?.id || nextId('acct'), active: true, status: 'active', createdAt: demo?.createdAt };
    saveAccount(demo);
    setActiveAccount(demo.id);
    audit('accounts', 'Demo account set to the 100K challenge rules: $6,000 target, $3,500 end-of-day trailing drawdown, $2,500 daily loss limit, 8 minis or 80 micros, no consistency rule.', {}, 'system');
  }
  // The two example profiles an earlier version created had numbers nobody
  // entered. Hide them once (kept in the database).
  if (getMeta('seedProfilesArchived') !== '1') {
    for (const a of all.filter((x) => x.type !== 'DEMO' && !x.config?.enteredByUser)) saveAccount({ ...a, active: false, status: 'archived' });
    setMeta('seedProfilesArchived', '1');
  }
}

export const listAccounts = () => loadAccounts().filter((a) => a.status !== 'archived');
export function getActiveAccount() {
  const all = listAccounts();
  return all.find((a) => a.active) || all.find((a) => a.type === 'DEMO') || null;
}

/** Switch the active profile. Live accounts can never be used for orders. */
export function activateAccount(id) {
  const target = listAccounts().find((a) => a.id === id);
  if (!target) throw new Error('Account not found.');
  if (target.type === 'LIVE_FUNDED') throw new Error('Live accounts are locked: this lab cannot place real orders.');
  setActiveAccount(id);
  audit('accounts', `The demo now follows "${target.label}".`, { id }, 'admin');
  return getActiveAccount();
}

// ---------------------------------------------------------------------------
//  Adding an account: every rule is asked for
// ---------------------------------------------------------------------------

/** Check the form. Returns { errors: {field: message}, value }. */
export function validateRules(input = {}) {
  const errors = {};
  const number = (key, label, min, max, { whole = false } = {}) => {
    const raw = input[key];
    const v = raw === '' || raw == null ? NaN : Number(raw);
    if (!Number.isFinite(v)) errors[key] = `Enter ${label}.`;
    else if (v < min || v > max) errors[key] = `${label[0].toUpperCase()}${label.slice(1)} should be between ${min.toLocaleString('en-US')} and ${max.toLocaleString('en-US')}.`;
    else if (whole && !Number.isInteger(v)) errors[key] = 'Use a whole number.';
    return v;
  };
  const choice = (key, options, message) => { if (!options.includes(input[key])) errors[key] = message; return input[key]; };

  const type = choice('type', ['PROP_CHALLENGE', 'LIVE_FUNDED'], 'Choose challenge or live.');
  const label = String(input.label || '').trim().slice(0, 60);
  if (!label) errors.label = 'Give the account a name.';
  const accountSize = number('accountSize', 'the account size', 1000, 1_000_000);
  const profitTarget = type === 'PROP_CHALLENGE' ? number('profitTarget', 'the profit target', 1, accountSize || 1_000_000) : null;
  const trailingMaxDrawdown = number('maxDrawdown', 'the maximum drawdown', 1, accountSize || 1_000_000);
  const drawdownType = choice('drawdownType', ['END_OF_DAY', 'INTRADAY'], 'Choose how the drawdown trails.');
  // "No rule" must be an explicit answer, never a blank field.
  const dailyLossLimit = input.noDailyLoss === true ? null : number('dailyLossLimit', 'the daily loss limit, or tick "none"', 1, accountSize || 1_000_000);
  const consistency = input.noConsistency === true ? null : number('consistencyPct', 'the consistency limit, or tick "none"', 1, 100);
  const maxMinis = number('maxMinis', 'the most minis allowed', 0, 100, { whole: true });
  const maxMicros = number('maxMicros', 'the most micros allowed', 0, 1000, { whole: true });
  if (maxMinis === 0 && maxMicros === 0) errors.maxMicros = 'At least one of the contract limits must be above zero.';
  const flattenByET = String(input.flattenByET || '');
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(flattenByET)) errors.flattenByET = 'Enter the time you must be flat, in ET.';
  else if (flattenByET < '09:31' || flattenByET > '16:59') errors.flattenByET = 'Use a time between 09:31 and 16:59 ET.';

  return {
    errors,
    value: {
      type, label, accountSize, profitTarget, trailingMaxDrawdown, dailyLossLimit,
      consistencyPct: consistency == null ? null : consistency / 100, flattenByET,
      firm: String(input.firm || 'Tradeify').trim().slice(0, 40), plan: String(input.plan || '').trim().slice(0, 40) || null,
      config: { drawdownType, maxMinis, maxMicros, enteredByUser: true, source: 'Rules you entered.' },
    },
  };
}

export function addAccount(input) {
  const { errors, value } = validateRules(input);
  if (Object.keys(errors).length) return { ok: false, errors, error: 'Some rules still need an answer.' };
  const account = {
    ...value, id: nextId('acct'), active: false, rules: { noHedging: true, tenSecondRule: true },
    status: value.type === 'LIVE_FUNDED' ? 'locked' : 'configured', createdAt: new Date().toISOString(),
  };
  saveAccount(account);
  audit('accounts', `Added "${account.label}" (${account.type === 'LIVE_FUNDED' ? 'live, locked' : 'challenge'}).`, { id: account.id }, 'admin');
  return { ok: true, account };
}

/** Hide an account. The row stays in the database. */
export function archiveAccount(id) {
  const a = listAccounts().find((x) => x.id === id);
  if (!a) throw new Error('Account not found.');
  if (a.type === 'DEMO') throw new Error('The demo account cannot be removed.');
  if (a.active) throw new Error('Switch the demo to another account first.');
  saveAccount({ ...a, status: 'archived' });
  audit('accounts', `Removed "${a.label}".`, { id }, 'admin');
}
