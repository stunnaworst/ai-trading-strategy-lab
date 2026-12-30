// =============================================================================
//  api.js — Thin wrappers around the backend JSON API + small shared helpers.
//  Kept dependency-free and readable so it's easy to extend.
// =============================================================================

async function jsonFetch(url, opts = {}) {
  const res = await fetch(url, opts);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `HTTP ${res.status}`);
    err.status = res.status; err.data = data; // callers can show field errors
    throw err;
  }
  return data;
}

const post = (url, body) => jsonFetch(url, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}),
});

export const api = {
  universe: () => jsonFetch('/api/universe'),

  // ---- Admin sign-in ----
  me: () => jsonFetch('/api/admin/me'),
  login: (password) => post('/api/admin/login', { password }),
  logout: () => post('/api/admin/logout'),
  changePassword: (current, next) => post('/api/admin/password', { current, next }),

  // ---- Prices ----
  bars: (symbol, timeframe) => jsonFetch(`/api/ohlcv?symbol=${symbol}&timeframe=${timeframe}`),
  feed: () => jsonFetch('/api/tradingview/status'),
  feedSetup: () => jsonFetch('/api/tradingview/setup'),

  // ---- Analysis run ----
  runPipeline: (symbol, timeframe) => post('/api/pipeline/run', { symbol, timeframe }),
  lastRun: () => jsonFetch('/api/pipeline/last'),

  // ---- Agent + sizing ----
  agent: () => jsonFetch('/api/agent/status'),
  agentMode: (mode) => post('/api/agent/mode', { mode }),
  sizing: () => jsonFetch('/api/risk/sizing'),

  // ---- Demo trading ----
  gate: (strategyId, runId) => jsonFetch(`/api/trading/gate/${encodeURIComponent(strategyId)}?run=${encodeURIComponent(runId || '')}`),
  approve: (strategyId, runId) => post('/api/trading/approve', { strategyId, runId }),
  reject: (strategyId, reason) => post('/api/trading/reject', { strategyId, reason }),
  positions: () => jsonFetch('/api/trading/positions'),
  kill: () => post('/api/risk/kill'),
  rearm: () => post('/api/risk/reset'),
  audit: (newestFirst = true, limit = 300) => jsonFetch(`/api/audit?newestFirst=${newestFirst}&limit=${limit}`),

  // ---- Research ----
  researchLink: (url) => post('/api/research/link', { url }),
  researchClear: () => post('/api/research/clear'),
  researchUpload: (file) => {
    const fd = new FormData();
    fd.append('paper', file);
    return jsonFetch('/api/research/upload', { method: 'POST', body: fd });
  },

  // ---- Market context ----
  clock: () => jsonFetch('/api/market/clock'),
  watch: () => jsonFetch('/api/market/watch'),
  agentsState: (since, limit = 40) =>
    jsonFetch(`/api/agents/state?${since != null ? `since=${since}&` : ''}limit=${limit}`),

  // ---- Accounts + rules ----
  accounts: () => jsonFetch('/api/accounts'),
  addAccount: (rules) => post('/api/accounts', rules),
  activateAccount: (id) => post('/api/accounts/activate', { id }),
  removeAccount: (id) => post('/api/accounts/remove', { id }),
  restartPractice: () => post('/api/accounts/restart-practice'),
  rulesStatus: () => jsonFetch('/api/accounts/rules-status'),
  ninjaPreview: (symbol) => jsonFetch(`/api/accounts/ninjatrader/preview?symbol=${encodeURIComponent(symbol)}`),
  journalToday: () => jsonFetch('/api/journal/today'),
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
export const fmtMoney = (v, d = 0) => (v == null ? '—' : `${v < 0 ? '-' : ''}$${Math.abs(Number(v)).toLocaleString('en-US', { minimumFractionDigits: Number.isInteger(Number(v)) ? d : 2, maximumFractionDigits: 2 })}`);
export const fmtPnl = (v) => (v == null ? '—' : `${v > 0 ? '+' : ''}${fmtMoney(v)}`);
export const fmtPrice = (v) => (v == null ? '—' : Number(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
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
