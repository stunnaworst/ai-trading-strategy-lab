// =============================================================================
//  market.js (frontend) — the Market panel.
//
//   1. TradingView's own embedded chart. TradingView does not allow CME futures
//      in embedded charts, so it shows the matching INDEX (a CFD quote). It is
//      for watching only; no trade ever uses it.
//   2. One tile per contract (NQ, MNQ, ES, MES) from the feed that trades DO
//      use: TradingView alerts posted to this lab. Prices are admin-only.
//   3. The admin's connection guide.
// =============================================================================
import { api, $, el, fmtPrice, fmtPct, toast } from './api.js?v=2';
import { isAdmin } from './admin.js?v=1';

const WIDGET = 'https://s3.tradingview.com/external-embedding/embed-widget-advanced-chart.js';
const INDEXES = { nasdaq: 'CAPITALCOM:US100', sp500: 'CAPITALCOM:US500' };

// ---- 1. Embedded chart -------------------------------------------------------
function showChart(key) {
  const host = $('#tv-chart');
  const small = window.innerWidth < 760;
  const script = document.createElement('script');
  script.src = WIDGET; script.async = true;
  script.textContent = JSON.stringify({
    autosize: true, symbol: INDEXES[key], interval: '5', theme: 'dark', style: '1',
    timezone: 'America/New_York', locale: 'en', allow_symbol_change: false,
    backgroundColor: '#13161a', gridColor: 'rgba(44,50,58,0.45)',
    hide_top_toolbar: small, hide_side_toolbar: true, hide_volume: true, save_image: false, calendar: false,
  });
  script.onerror = () => { host.innerHTML = '<p class="empty tv-fail">The TradingView chart could not load. The price feed does not depend on it.</p>'; };
  // TradingView resizes its own container, so it gets an inner one.
  host.replaceChildren(el('div', { class: 'tradingview-widget-container' }, [el('div', { class: 'tradingview-widget-container__widget' }), script]));
  document.querySelectorAll('[data-index]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.index === key)));
}

// ---- 2. Contract tiles -------------------------------------------------------
const STATES = {
  live: ['is-live', 'Live'], delayed: ['is-delayed', 'Delayed'], stale: ['is-off', 'Stopped'],
  closed: ['is-off', 'Market closed'], waiting: ['is-off', 'Not connected'], mismatch: ['is-bad', 'Blocked'],
};

/** A tiny line of the last hour, drawn as SVG. */
function sparkline(values) {
  if (!values || values.length < 2) return null;
  const min = Math.min(...values), span = Math.max(...values) - min || 1;
  const points = values.map((v, i) => `${(i / (values.length - 1) * 100).toFixed(1)},${(27 - (v - min) / span * 25).toFixed(1)}`).join(' ');
  return el('div', { class: `spark ${values.at(-1) >= values[0] ? 'up' : 'down'}`,
    html: `<svg viewBox="0 0 100 28" preserveAspectRatio="none" aria-hidden="true"><polyline points="${points}"/></svg>` });
}

function tile(c) {
  const [cls, text] = STATES[c.state] || STATES.waiting;
  return el('div', { class: `contract ${cls}`, title: c.note }, [
    el('div', { class: 'ct-head' }, [
      el('strong', {}, c.symbol),
      el('span', { class: 'ct-state' }, text),
    ]),
    c.price != null ? el('div', { class: 'ct-price' }, [
      el('span', {}, fmtPrice(c.price)),
      el('span', { class: c.changePct > 0 ? 'm-good' : c.changePct < 0 ? 'm-bad' : '' }, fmtPct(c.changePct)),
    ]) : null,
    sparkline(c.spark),
    el('div', { class: 'ct-spec' }, `$${c.pointValue} per point${c.spec ? (c.spec.match ? ' · matches TradingView' : ' · TradingView disagrees') : ''}`),
  ]);
}

function feedLine(f) {
  if (f.contracts.some((c) => c.state === 'mismatch')) return 'TradingView reports a different contract size from the lab. That contract is blocked until this is fixed.';
  return {
    live: 'Bars are arriving from TradingView. Demo trades fill on these prices.',
    delayed: `${f.contracts.find((c) => c.state === 'delayed')?.note || ''} Without the CME real-time subscription TradingView sends prices about 10 minutes late. Demo fills use the delayed prices.`,
    stale: 'Bars have stopped arriving. New trades are blocked. Check that the TradingView alert is still active.',
    closed: 'The futures market is closed.',
    waiting: 'TradingView is not connected yet, so no demo trade can open.',
  }[f.state] || '';
}

let feed = null;
export const currentFeed = () => feed;
export async function refreshFeed() {
  try { feed = await api.feed(); } catch { return; } // keep the last paint
  $('#contracts').replaceChildren(...feed.contracts.map(tile));
  const [cls, text] = STATES[feed.state] || STATES.waiting;
  $('#feed-badge').className = `feed-badge ${cls}`;
  $('#feed-badge').textContent = `Feed: ${text.toLowerCase()}`;
  $('#feed-line').textContent = feedLine(feed) + (!isAdmin() && ['live', 'delayed'].includes(feed.state) ? ' Prices are shown to the signed-in admin only, because the exchange licenses them to one person.' : '');
}

// ---- 3. Connection guide (admin) ---------------------------------------------
async function loadSetup() {
  const host = $('#feed-setup');
  if (host.dataset.loaded) return;
  try {
    const s = await api.feedSetup();
    host.dataset.loaded = '1';
    host.querySelector('#hook-url').textContent = s.webhookUrl;
    host.querySelector('#hook-script').textContent = s.script;
  } catch (e) { toast(e.message, 'bad'); }
}

export function startMarketPanel() {
  showChart('nasdaq');
  document.querySelectorAll('[data-index]').forEach((b) => b.addEventListener('click', () => showChart(b.dataset.index)));
  $('#feed-setup').addEventListener('toggle', (e) => { if (e.target.open) loadSetup(); });
  document.querySelectorAll('[data-copy]').forEach((b) => b.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText($(b.dataset.copy).textContent); toast('Copied.', 'good'); }
    catch { toast('Copying was blocked. Select the text and copy it by hand.', 'bad'); }
  }));
  setInterval(refreshFeed, 10_000);
  return refreshFeed();
}
