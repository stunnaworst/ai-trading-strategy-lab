// =============================================================================
//  accounts.js — Accounts and rules panel.
//
//   • which rules the demo follows, and where each limit stands right now
//   • adding a challenge or live account: the form asks for EVERY rule and
//     nothing is filled in, because plans differ and firms change their numbers
//   • live accounts are saved but locked: the lab cannot send real orders
//   • a dry-run NinjaTrader order preview
//
//  No broker logins are ever asked for. Changes need the admin sign-in.
// =============================================================================
import { api, $, el, fmtMoney, toast } from './api.js?v=3';
import { isAdmin } from './admin.js?v=2';

const TYPE = { DEMO: ['tag-demo', 'Demo'], PROP_CHALLENGE: ['tag-real', 'Challenge'], LIVE_FUNDED: ['tag-none', 'Live, locked'] };
const TRAILS = { END_OF_DAY: 'end of day', INTRADAY: 'intraday' };

let onChanged = () => {};

/** Run an admin action, show a refusal, then redraw. */
async function act(call, done) {
  try { await call(); toast(done, 'good'); } catch (e) { toast(e.message, 'bad'); return; }
  await renderAccounts(onChanged);
  onChanged();
}

// ---- Account cards -------------------------------------------------------------
function accountCard(a) {
  const [cls, text] = TYPE[a.type];
  const c = a.config || {};
  const fact = (k, v) => el('div', {}, [el('span', {}, k), v]);
  return el('div', { class: `acct-card ${a.active ? 'acct-active' : ''}` }, [
    el('div', { class: 'acct-head' }, [
      el('strong', {}, a.label),
      el('span', { class: `tag ${cls}` }, text),
      a.active ? el('span', { class: 'tag tag-real' }, 'Demo follows this') : null,
    ]),
    el('div', { class: 'acct-grid' }, [
      fact('Size', fmtMoney(a.accountSize)),
      fact('Target', a.profitTarget ? fmtMoney(a.profitTarget) : 'None'),
      fact('Drawdown', `${fmtMoney(a.trailingMaxDrawdown)}, ${TRAILS[c.drawdownType] || '—'}`),
      fact('Daily loss', a.dailyLossLimit ? fmtMoney(a.dailyLossLimit) : 'None'),
      fact('Contracts', `${c.maxMinis ?? '—'} mini / ${c.maxMicros ?? '—'} micro`),
      fact('Consistency', a.consistencyPct ? `${Math.round(a.consistencyPct * 100)}%` : 'None'),
      fact('Flat by', `${a.flattenByET} ET`),
    ]),
    c.source ? el('p', { class: 'hint' }, c.source) : null,
    isAdmin() && a.type !== 'DEMO' || (isAdmin() && !a.active) ? el('div', { class: 'acct-buttons' }, [
      !a.active && a.type !== 'LIVE_FUNDED' ? el('button', { class: 'btn btn-sm', onclick: () => {
        if (confirm(`Follow "${a.label}" on the demo? The demo balance restarts at ${fmtMoney(a.accountSize)}.`)) act(() => api.activateAccount(a.id), `The demo now follows ${a.label}.`);
      } }, 'Use on the demo') : null,
      a.type !== 'DEMO' && !a.active ? el('button', { class: 'btn btn-sm btn-ghost', onclick: () => {
        if (confirm(`Remove "${a.label}" from the list?`)) act(() => api.removeAccount(a.id), 'Account removed.');
      } }, 'Remove') : null,
    ]) : null,
  ]);
}

// ---- Rule status ----------------------------------------------------------------
function ruleRow(name, state, note) {
  return el('div', { class: `rule-row rule-${state}` }, [el('div', { class: 'rule-name' }, name), el('div', { class: 'rule-note' }, note)]);
}
const ok = (bad, level = 'bad') => (bad ? level : 'good');

function ruleRows(r) {
  return [
    ruleRow('Trailing drawdown', ok(r.trailingDrawdown.breached), r.trailingDrawdown.note),
    ruleRow(r.dailyLossLimit.setByLab ? 'Daily loss limit (set by the lab)' : 'Daily loss limit', ok(r.dailyLossLimit.breached), r.dailyLossLimit.note),
    r.profitTarget ? ruleRow('Profit target', 'good', r.profitTarget.note) : null,
    ruleRow('Contract limit', 'good', r.contracts.note),
    ruleRow('Two-loss stop (lab rule)', ok(r.lossStop.breached, 'warn'), r.lossStop.note),
    ruleRow('One direction only', 'good', r.noHedging.note),
    ruleRow('Flat by the close', 'good', r.flatten.note),
    ruleRow('Time between entries', ok(!r.cooldown.ok, 'warn'), r.cooldown.note),
    ruleRow('10-second rule', ok(!r.tenSecondRule.ok, 'warn'), r.tenSecondRule.note),
    ruleRow('Consistency', ok(!r.consistency.ok, 'warn'), r.consistency.note),
  ].filter(Boolean);
}

// ---- Add an account ---------------------------------------------------------------
function field(name, label, input, hint) {
  return el('label', { class: 'field', 'data-field': name }, [
    el('span', { class: 'field-label' }, label), input,
    hint ? el('span', { class: 'field-hint' }, hint) : null,
    el('span', { class: 'field-error', id: `err-${name}` }),
  ]);
}
const numberInput = (name, attrs = {}) => el('input', { type: 'number', name, inputmode: 'decimal', min: '0', step: 'any', 'aria-describedby': `err-${name}`, ...attrs });
const select = (name, options) => el('select', { name, 'aria-describedby': `err-${name}` },
  [['', 'Choose'], ...options].map(([v, t]) => el('option', { value: v }, t)));

/** A number box with an explicit "none" tick, so a blank is never taken as "no rule". */
function optionalNumber(name, noneName, noneText) {
  const input = numberInput(name);
  const tick = el('input', { type: 'checkbox', name: noneName });
  tick.addEventListener('change', () => { input.disabled = tick.checked; if (tick.checked) input.value = ''; });
  return el('span', { class: 'with-none' }, [input, el('span', { class: 'none-tick' }, [tick, noneText])]);
}

function accountForm() {
  const form = el('form', { class: 'acct-form', novalidate: '' }, [
    el('p', { class: 'hint' }, 'Copy each rule from your own dashboard. Nothing is filled in for you, because plans differ and firms change their numbers. No logins are asked for.'),
    el('div', { class: 'fields' }, [
      field('type', 'Account type', select('type', [['PROP_CHALLENGE', 'Challenge'], ['LIVE_FUNDED', 'Live (saved, but locked)']])),
      field('label', 'Name', el('input', { type: 'text', name: 'label', maxlength: '60', autocomplete: 'off' })),
      field('firm', 'Firm', el('input', { type: 'text', name: 'firm', maxlength: '40', placeholder: 'Tradeify', autocomplete: 'off' }), 'Blank means Tradeify.'),
      field('plan', 'Plan', el('input', { type: 'text', name: 'plan', maxlength: '40', autocomplete: 'off' }), 'Optional.'),
      field('accountSize', 'Account size ($)', numberInput('accountSize')),
      field('profitTarget', 'Profit target ($)', numberInput('profitTarget')),
      field('maxDrawdown', 'Maximum drawdown ($)', numberInput('maxDrawdown')),
      field('drawdownType', 'Drawdown follows', select('drawdownType', [['END_OF_DAY', 'End-of-day balance'], ['INTRADAY', 'Highest balance during the day']])),
      field('dailyLossLimit', 'Daily loss limit ($)', optionalNumber('dailyLossLimit', 'noDailyLoss', 'None')),
      field('consistencyPct', 'Consistency limit (%)', optionalNumber('consistencyPct', 'noConsistency', 'None')),
      field('maxMinis', 'Most minis at once', numberInput('maxMinis', { step: '1' })),
      field('maxMicros', 'Most micros at once', numberInput('maxMicros', { step: '1' })),
      field('flattenByET', 'Flat by (New York time)', el('input', { type: 'time', name: 'flattenByET', 'aria-describedby': 'err-flattenByET' })),
    ]),
    el('button', { class: 'btn btn-primary', type: 'submit' }, 'Save account'),
  ]);
  const type = form.elements.type;
  type.addEventListener('change', () => { $('[data-field=profitTarget]', form).hidden = type.value === 'LIVE_FUNDED'; });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(form));
    body.noDailyLoss = form.elements.noDailyLoss.checked;
    body.noConsistency = form.elements.noConsistency.checked;
    form.querySelectorAll('.field-error').forEach((n) => { n.textContent = ''; });
    try {
      await api.addAccount(body);
      toast('Account saved.', 'good');
      await renderAccounts(onChanged);
    } catch (err) {
      const errors = err.data?.errors || {};
      for (const [name, text] of Object.entries(errors)) { const n = $(`#err-${name}`, form); if (n) n.textContent = text; }
      const first = Object.keys(errors)[0];
      if (first) form.elements[first]?.focus();
      toast(err.message, 'bad');
    }
  });
  return form;
}

// ---- NinjaTrader preview -------------------------------------------------------------
function ninjaPreview(connection) {
  const out = el('div', {});
  const pick = el('select', { 'aria-label': 'Contract to preview' }, ['MNQ', 'NQ', 'MES', 'ES'].map((s) => el('option', {}, s)));
  const show = async () => {
    try {
      const p = await api.ninjaPreview(pick.value);
      out.replaceChildren(
        el('p', { class: 'nt-contract' }, [el('strong', {}, p.contract.ninjaSymbol), ` (${p.contract.shortCode}), expires ${p.contract.expiry}, rolls ${p.contract.rollDate}`]),
        el('pre', { class: 'nt-oif' }, p.oifText));
    } catch (e) { out.replaceChildren(el('p', { class: 'muted' }, e.message)); }
  };
  return [
    el('ul', { class: 'rule-list' }, connection.points.map((p) => el('li', {}, p))),
    el('div', { class: 'form-row' }, [pick, el('button', { class: 'btn btn-sm', onclick: show }, 'Preview an order (nothing is sent)')]),
    out,
  ];
}

// ---- Panel -----------------------------------------------------------------------------
export async function renderAccounts(changed = onChanged) {
  onChanged = changed;
  const host = $('#accounts-panel');
  let data, status;
  try { [data, status] = await Promise.all([api.accounts(), api.rulesStatus()]); }
  catch (e) { host.replaceChildren(el('p', { class: 'muted' }, `Accounts unavailable: ${e.message}`)); return; }

  host.replaceChildren(...[
    el('div', { class: 'acct-layout' }, [
      el('div', {}, [
        el('div', { class: 'acct-cards' }, data.accounts.map(accountCard)),
        isAdmin() ? el('details', { class: 'add-account' }, [el('summary', {}, 'Add a challenge or live account'), accountForm()]) : null,
      ]),
      el('div', {}, [
        el('h3', { class: 'section-label' }, 'Where the demo stands on each rule'),
        ...(status.ok ? ruleRows(status) : [el('p', { class: 'muted' }, 'No active account.')]),
        isAdmin() ? el('button', { class: 'btn btn-sm btn-ghost restart', onclick: () => {
          if (confirm('Restart the demo balance? Past trades stay in the records but stop counting.')) act(api.restartPractice, 'Practice restarted.');
        } }, 'Restart practice') : null,
      ]),
    ]),
    el('details', {}, [el('summary', {}, 'NinjaTrader connection: not connected'), ...ninjaPreview(data.connection)]),
  ]);
}
