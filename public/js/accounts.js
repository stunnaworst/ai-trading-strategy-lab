// =============================================================================
//  accounts.js — Accounts & Prop Rules panel (D9–D12). Front end.
//
//  Renders:
//   • an honesty notice (demo-enforced, not connected, no credentials),
//   • the account / prop-challenge profile cards + activate controls,
//   • a config-only Tradeify profile form (broker-link fields DISABLED/greyed),
//   • the LIVE prop-rule status (trailing DD, daily loss, consistency, 10s),
//   • the Tradeify rule list + NinjaTrader connection reality,
//   • a DRY-RUN NinjaTrader OIF preview with the resolved FRONT-MONTH contract.
//
//  Everything is read from /api/accounts/*. No credentials are ever collected.
// =============================================================================
import { api, $, el, fmtMoney, toast } from './api.js';

const root = () => document.getElementById('accounts-panel');

const NOTICE = `This is a <strong>demo-enforced prop-rule simulation</strong>. NinjaTrader and Tradeify are
  <strong>NOT connected</strong> — no credentials are collected or stored, and <strong>no live orders</strong> are
  placed. Prop rules are modelled from Tradeify's published rules <em>(as of Nov 2026 — verify current rules in the
  Tradeify Help Center)</em>. Not financial advice; backtests are not guarantees of future results.`;

function badge(text, kind) { return `<span class="tag-${kind}">${text}</span>`; }

function profileCard(a) {
  const typeKind = a.type === 'DEMO' ? 'demo' : (a.type === 'LIVE_FUNDED' ? 'synthetic' : 'backtest');
  const locked = a.status === 'locked';
  return `
    <div class="acct-card ${a.active ? 'acct-active' : ''}">
      <div class="acct-head">
        <strong>${a.label}</strong>
        ${a.active ? badge('ACTIVE', 'real') : ''}
        ${badge(a.type.replace('_', ' '), typeKind)}
        ${locked ? badge('LOCKED (P1)', 'synthetic') : ''}
      </div>
      <div class="acct-grid">
        <div><span>Size</span>${fmtMoney(a.accountSize)}</div>
        <div><span>Trailing DD</span>${fmtMoney(a.trailingMaxDrawdown)}</div>
        <div><span>Daily loss</span>${a.dailyLossLimit ? fmtMoney(a.dailyLossLimit) : '—'}</div>
        <div><span>Consistency</span>${a.consistencyPct ? (a.consistencyPct * 100).toFixed(0) + '%' : '—'}</div>
        <div><span>Profit target</span>${a.profitTarget ? fmtMoney(a.profitTarget) : '—'}</div>
        <div><span>Flatten by</span>${a.flattenByET} ET</div>
      </div>
      ${a.active ? '' : `<button class="btn btn-small" data-activate="${a.id}" ${locked ? 'disabled title="Live funded profiles are locked in Phase 1"' : ''}>Activate</button>`}
    </div>`;
}

function statusRow(label, obj, extra = '') {
  const kind = obj.breached ? 'bad' : 'good';
  return `<div class="rule-row rule-${kind}">
    <div class="rule-name">${label} <span class="rule-sev">${obj.severity || ''}</span></div>
    <div class="rule-note">${obj.note}${extra}</div>
  </div>`;
}

function renderStatus(s) {
  if (!s || !s.ok) return '<p class="muted">No active account.</p>';
  const td = s.trailingDrawdown, dll = s.dailyLossLimit, c = s.consistency, t = s.tenSecondRule;
  const fg = s.frequencyGuards;
  const tenKind = t.ok ? 'good' : 'warn';
  const consKind = !c.applicable ? 'good' : (c.payoutEligible ? 'good' : 'warn');
  const flags = (t.subTenSecondTrades || []).length;
  return `
    <div class="rule-status">
      <div class="rule-topline">
        Net-liq <strong>${fmtMoney(s.netLiq)}</strong> · equity ${fmtMoney(s.equity)} · unrealized ${fmtMoney(s.unrealized)}
        ${s.halted ? badge('HALTED: ' + s.haltReason, 'synthetic') : badge('TRADING OK', 'real')}
      </div>
      ${s.account && s.riskTier ? `
      <div class="rule-row rule-good">
        <div class="rule-name">Active account → risk tier <span class="rule-sev">SIZE-AWARE</span></div>
        <div class="rule-note">
          Enforcing <strong>${s.account.label}</strong> · size <strong>${fmtMoney(s.account.size)}</strong>.
          Risk recognizes this size → daily loss limit <strong>${s.riskTier.dailyLossLimit != null ? fmtMoney(s.riskTier.dailyLossLimit) : '—'}</strong>,
          trailing max drawdown <strong>${s.riskTier.trailingMaxDrawdown != null ? fmtMoney(s.riskTier.trailingMaxDrawdown) : '—'}</strong>
          (from the $${(s.account.size / 1000)}k tier)${s.riskTier.tierMatch === false ? ' <span class="rule-sev">OVERRIDE</span>' : ''}.
          Switching the active account/size recomputes both.
        </div>
      </div>` : ''}
      ${statusRow('Trailing max drawdown', td, ` <small>(floor ${fmtMoney(td.floor)}, HWM ${fmtMoney(td.highWaterMark)})</small>`)}
      ${statusRow('Daily loss limit', dll)}
      ${s.lossStop && s.lossStop.enabled ? `
      <div class="rule-row rule-${s.lossStop.breached ? 'warn' : 'good'}">
        <div class="rule-name">Two-loss daily stop <span class="rule-sev">ENFORCED</span></div>
        <div class="rule-note">${s.lossStop.note}</div>
      </div>` : ''}
      <div class="rule-row rule-${consKind}">
        <div class="rule-name">Consistency <span class="rule-sev">REPORT</span></div>
        <div class="rule-note">${c.note}</div>
      </div>
      <div class="rule-row rule-${tenKind}">
        <div class="rule-name">10-second rule <span class="rule-sev">REPORT</span></div>
        <div class="rule-note">${t.note} ${t.totalTrades ? `(${t.pctTradesOver10s}% of trades &gt;10s, ${t.pctProfitFromOver10s}% of profit; ${flags} sub-10s flag${flags === 1 ? '' : 's'})` : ''}</div>
      </div>
      <div class="rule-row rule-good">
        <div class="rule-name">Flatten by deadline <span class="rule-sev">AUTO</span></div>
        <div class="rule-note">${s.flatten.note}</div>
      </div>
      <div class="rule-row rule-good">
        <div class="rule-name">No hedging <span class="rule-sev">${s.noHedging.enabled ? 'ON' : 'OFF'}</span></div>
        <div class="rule-note">Opposing positions in NQ/MNQ/ES/MES are blocked. Open now: ${s.noHedging.openPositions.length}.</div>
      </div>
      ${fg ? `
      <div class="rule-row rule-${fg.cooldownOk ? 'good' : 'warn'}">
        <div class="rule-name">Anti-HFT cooldown <span class="rule-sev">ENFORCED</span></div>
        <div class="rule-note">Minimum ${fg.cooldownSeconds}s between entries. ${fg.cooldownOk ? 'Ready — no cooldown active.' : `Waiting ${fg.cooldownRemainingSec}s before the next entry.`}</div>
      </div>
      <div class="rule-row rule-good">
        <div class="rule-name">Minimum hold <span class="rule-sev">ENFORCED</span></div>
        <div class="rule-note">Each trade stays open ≥ ${fg.minHoldSeconds}s before a stop/take-profit exit${fg.openPositions && fg.minHoldRemainingSec > 0 ? ` (youngest open: ${fg.minHoldRemainingSec}s to go)` : ''}. Compliance/safety flattens override this.</div>
      </div>` : ''}
      <div class="rule-actions">
        <button class="btn btn-small" id="rules-refresh">Refresh status</button>
        <button class="btn btn-small btn-ghost" id="rules-reset">Reset prop state (demo)</button>
      </div>
    </div>`;
}

function configForm(presets) {
  const sizes = Object.keys(presets.tiers);
  return `
    <form id="acct-form" class="acct-form">
      <div class="form-row">
        <label>Plan
          <select name="plan">
            <option value="Growth">Growth (35% consistency)</option>
            <option value="Lightning">Lightning (tiered 20→30%)</option>
            <option value="Select">Select (30% eval / none funded)</option>
          </select>
        </label>
        <label>Account size
          <select name="accountSize">${sizes.map((s) => `<option value="${s}">$${(s / 1000)}k</option>`).join('')}</select>
        </label>
        <label>Type
          <select name="type">
            <option value="PROP_CHALLENGE">Prop challenge (eval)</option>
            <option value="LIVE_FUNDED">Funded (config only — locked P1)</option>
          </select>
        </label>
      </div>
      <fieldset class="broker-fields" disabled>
        <legend>Broker link (disabled in Phase 1 — no credentials collected)</legend>
        <div class="form-row">
          <label>Tradovate username <input type="text" placeholder="disabled in Phase 1"></label>
          <label>Tradovate API key <input type="password" placeholder="never stored"></label>
        </div>
      </fieldset>
      <button class="btn" type="submit">Save profile (config only)</button>
    </form>`;
}

function ntPreview() {
  return `
    <div class="nt-preview">
      <div class="form-row">
        <label>Instrument
          <select id="nt-symbol"><option>NQ</option><option>MNQ</option><option>ES</option><option>MES</option></select>
        </label>
        <button class="btn btn-small" id="nt-btn">Preview NinjaTrader order (dry-run)</button>
      </div>
      <div id="nt-out"></div>
    </div>`;
}

export async function renderAccounts() {
  const host = root();
  if (!host) return;
  let data, presets, tradeify, status;
  try {
    [data, presets, tradeify, status] = await Promise.all([
      api.accounts(), api.accountPresets(), api.tradeify(), api.rulesStatus(),
    ]);
  } catch (e) { host.innerHTML = `<p class="muted">Accounts unavailable: ${e.message}</p>`; return; }

  const conn = tradeify.connection;
  host.innerHTML = `
    <div class="acct-notice">${NOTICE}</div>
    <div class="acct-cards">${data.accounts.map(profileCard).join('')}</div>

    <h3 class="section-label">Live prop-rule status — enforced on the active DEMO account</h3>
    <div id="rules-host">${renderStatus(status)}</div>

    <h3 class="section-label">Configure a Tradeify profile (config only)</h3>
    ${configForm(presets)}

    <h3 class="section-label">Tradeify rules in force (modelled — verify in Help Center)</h3>
    <ul class="rule-list">${tradeify.rules.map((r) => `<li>${r}</li>`).join('')}</ul>

    <h3 class="section-label">NinjaTrader / Tradeify connection — <span class="tag-synthetic">NOT CONNECTED</span></h3>
    <ul class="rule-list">${conn.points.map((p) => `<li>${p}</li>`).join('')}</ul>

    <h3 class="section-label">NinjaTrader order preview (dry-run) — uses the resolved front-month contract</h3>
    ${ntPreview()}`;

  wire(host);
}

function wire(host) {
  host.querySelectorAll('[data-activate]').forEach((b) =>
    b.addEventListener('click', async () => {
      try { await api.activateAccount(b.dataset.activate); toast('Active account switched', 'good'); renderAccounts(); }
      catch (e) { toast(e.message, 'bad'); }
    }));

  const refresh = host.querySelector('#rules-refresh');
  if (refresh) refresh.addEventListener('click', async () => {
    const s = await api.rulesStatus();
    host.querySelector('#rules-host').innerHTML = renderStatus(s);
    wire(host);
  });
  const reset = host.querySelector('#rules-reset');
  if (reset) reset.addEventListener('click', async () => {
    const s = await api.rulesReset(); toast('Prop state reset', 'good');
    host.querySelector('#rules-host').innerHTML = renderStatus(s);
    wire(host);
  });

  const form = host.querySelector('#acct-form');
  if (form) form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(form);
    try {
      await api.saveAccount({ plan: fd.get('plan'), accountSize: fd.get('accountSize'), type: fd.get('type') });
      toast('Profile saved (config only)', 'good'); renderAccounts();
    } catch (err) { toast(err.message, 'bad'); }
  });

  const ntBtn = host.querySelector('#nt-btn');
  if (ntBtn) ntBtn.addEventListener('click', async () => {
    const sym = host.querySelector('#nt-symbol').value;
    const out = host.querySelector('#nt-out');
    try {
      const p = await api.ninjaPreview(sym);
      out.innerHTML = `
        <div class="nt-contract">${badge('FRONT-MONTH', 'real')} <strong>${p.contract.ninjaSymbol}</strong>
          (${p.contract.shortCode}) · expires ${p.contract.expiry} · rolls ${p.contract.rollDate}
          (${p.contract.daysToRoll}d)</div>
        <p class="nt-caveat">${p.contract.caveat}</p>
        <pre class="nt-oif">${p.oifText.replace(/</g, '&lt;')}</pre>
        <p class="muted">${p.note}</p>`;
    } catch (e) { out.innerHTML = `<p class="muted">Preview failed: ${e.message}</p>`; }
  });
}
