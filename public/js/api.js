// =============================================================================
//  api.js — Thin wrappers around the backend JSON API + small shared helpers.
//  Kept dependency-free and readable so it's easy to extend.
// =============================================================================

async function jsonFetch(url, opts = {}) {
  const res = await fetch(url, opts);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

export const api = {
  universe: () => jsonFetch('/api/universe'),
  ohlcv: (symbol, timeframe) => jsonFetch(`/api/ohlcv?symbol=${symbol}&timeframe=${timeframe}`),
  runPipeline: (symbol, timeframe) =>
    jsonFetch('/api/pipeline/run', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ symbol, timeframe }),
    }),
  lastRun: () => jsonFetch('/api/pipeline/last'),
  gate: (strategyId) => jsonFetch(`/api/trading/gate/${strategyId}`),
  approve: (strategyId, approvedBy) =>
    jsonFetch('/api/trading/approve', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ strategyId, approvedBy }),
    }),
  reject: (strategyId, reason) =>
    jsonFetch('/api/trading/reject', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ strategyId, reason }),
    }),
  tick: () => jsonFetch('/api/trading/tick', { method: 'POST' }),
  positions: () => jsonFetch('/api/trading/positions'),
  risk: () => jsonFetch('/api/risk'),
  kill: () => jsonFetch('/api/risk/kill', { method: 'POST' }),
  resetRisk: () => jsonFetch('/api/risk/reset', { method: 'POST' }),
  audit: (newestFirst = true, limit = 300) => jsonFetch(`/api/audit?newestFirst=${newestFirst}&limit=${limit}`),
  researchLink: (url) =>
    jsonFetch('/api/research/link', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url }),
    }),
  researchClear: () => jsonFetch('/api/research/clear', { method: 'POST' }),

  // ---- Market context (clock / breadth / macro / KB / watch loop) ----
  clock: () => jsonFetch('/api/market/clock'),
  internals: () => jsonFetch('/api/market/internals'),
  macro: () => jsonFetch('/api/market/macro'),
  kbManifest: () => jsonFetch('/api/market/kb/manifest'),
  watch: () => jsonFetch('/api/market/watch'),

  // ---- Agent ecosystem (coordination fabric — read-only, inform-only) ----
  agentsState: (since, limit = 40) =>
    jsonFetch(`/api/agents/state?${since != null ? `since=${since}&` : ''}limit=${limit}`),

  // ---- Accounts & prop rules (D9–D12) ----
  accounts: () => jsonFetch('/api/accounts'),
  accountPresets: () => jsonFetch('/api/accounts/presets'),
  saveAccount: (profile) =>
    jsonFetch('/api/accounts', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(profile),
    }),
  activateAccount: (id) =>
    jsonFetch('/api/accounts/activate', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id }),
    }),
  rulesStatus: () => jsonFetch('/api/accounts/rules-status'),
  rulesReset: () => jsonFetch('/api/accounts/rules-reset', { method: 'POST' }),
  ninjaPreview: (symbol, side = 'long') =>
    jsonFetch(`/api/accounts/ninjatrader/preview?symbol=${encodeURIComponent(symbol)}&side=${side}`),
  tradeify: () => jsonFetch('/api/accounts/tradeify'),
  journalToday: () => jsonFetch('/api/journal/today'),
  researchUpload: (file) => {
    const fd = new FormData();
    fd.append('paper', file);
    return jsonFetch('/api/research/upload', { method: 'POST', body: fd });
  },
};

// ---- Small DOM / format helpers ----
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') node.className = v;
    else if (k === 'html') node.innerHTML = v;
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
    else if (v != null) node.setAttribute(k, v);
  }
  for (const c of [].concat(children)) {
    if (c == null) continue;
    node.append(c.nodeType ? c : document.createTextNode(String(c)));
  }
  return node;
}

export const fmtPct = (v) => (v == null ? '—' : `${v > 0 ? '+' : ''}${Number(v).toFixed(2)}%`);
export const fmtNum = (v, d = 2) => (v == null ? '—' : Number(v).toFixed(d));
export const fmtMoney = (v) => (v == null ? '—' : `$${Number(v).toLocaleString('en-US', { maximumFractionDigits: 2 })}`);
export const fmtTime = (iso) => new Date(iso).toLocaleTimeString('en-US', { hour12: false });

let toastTimer;
export function toast(msg, kind = '') {
  let t = $('#toast');
  if (!t) { t = el('div', { id: 'toast', class: 'toast' }); document.body.append(t); }
  t.className = `toast ${kind ? 'toast-' + kind : ''}`;
  t.textContent = msg;
  requestAnimationFrame(() => t.classList.add('show'));
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 3200);
}
