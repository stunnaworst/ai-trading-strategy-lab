// =============================================================================
//  market.js (frontend) — the Market panel.
//
//   1. Candles of the futures bars the demo really trades on (admin only), with
//      the open trade's entry, stop and target drawn on them. Drawn with
//      TradingView's open-source Lightweight Charts, stored in /vendor.
//   2. TradingView's own embedded chart of the matching INDEX. TradingView does
//      not allow CME futures in embedded charts. For watching only.
//   3. One tile per contract, and the TradingView guide.
// =============================================================================
import { api, $, el, fmtPrice, fmtPct, toast } from './api.js?v=4';
import { isAdmin } from './admin.js?v=3';

const WIDGET = 'https://s3.tradingview.com/external-embedding/embed-widget-advanced-chart.js';
const INDEXES = { nasdaq: 'CAPITALCOM:US100', sp500: 'CAPITALCOM:US500' };
const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

let view = null;     // 'MNQ' | 'NQ' | 'MES' | 'ES' | 'nasdaq' | 'sp500'
let chart = null, candles = null, markers = null, lines = [];
let book = { positions: [] };

// ---- 1. Futures candles --------------------------------------------------------
// The library labels times in UTC, so times are shifted to read as New York time.
const etParts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' });
function etSeconds(ms) {
  const p = Object.fromEntries(etParts.formatToParts(ms).map((x) => [x.type, Number(x.value)]));
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) / 1000;
}
const bucket = (ms) => etSeconds(Math.floor(ms / 300_000) * 300_000);

function closeChart() { chart?.remove(); chart = candles = markers = null; lines = []; }

function buildChart(host) {
  const LW = window.LightweightCharts;
  chart = LW.createChart(host, {
    autoSize: true,
    layout: { background: { color: css('--bg-elev') }, textColor: css('--text-dim'), fontFamily: css('--font'), fontSize: 11 },
    grid: { vertLines: { visible: false }, horzLines: { color: css('--border-soft') } },
    rightPriceScale: { borderVisible: false }, timeScale: { borderColor: css('--border-soft'), timeVisible: true, secondsVisible: false, rightOffset: 6, barSpacing: 7 },
    crosshair: { mode: LW.CrosshairMode.Normal },
    handleScroll: { mouseWheel: false, vertTouchDrag: false }, handleScale: { mouseWheel: false }, // let the page scroll
  });
  candles = chart.addSeries(LW.CandlestickSeries, {
    upColor: css('--good'), downColor: css('--bad'), wickUpColor: css('--good'), wickDownColor: css('--bad'), borderVisible: false,
    priceFormat: { type: 'price', precision: 2, minMove: 0.25 },
  });
  markers = LW.createSeriesMarkers(candles, []);
}

function drawTrades() {
  if (!candles) return;
  const mine = book.positions.filter((p) => p.symbol === view);
  lines.forEach((l) => candles.removePriceLine(l));
  lines = mine.filter((p) => p.status === 'open').flatMap((p) => [
    ['--accent', p.entry, `Bought ${p.qty}`], ['--bad', p.stop, 'Stop'], ['--good', p.takeProfit, 'Target'],
  ].map(([color, price, title]) => candles.createPriceLine({ price, title, color: css(color), lineWidth: 1, lineStyle: title.startsWith('B') ? 0 : 2 })));
  markers.setMarkers(mine.flatMap((p) => [
    { time: bucket(p.fillBarT || Date.parse(p.openedAt)), position: 'belowBar', shape: 'arrowUp', color: css('--accent'), text: p.closedAt ? `Buy ${p.qty}` : '' },
    p.closedAt ? { time: bucket(Date.parse(p.closedAt)), position: 'aboveBar', shape: 'arrowDown', color: css(p.pnl >= 0 ? '--good' : '--bad'), text: 'Exit' } : null,
  ]).filter(Boolean).sort((a, b) => a.time - b.time));
}

async function drawBars(symbol, first) {
  try {
    const { bars } = await api.bars(symbol, '5m');
    if (view !== symbol) return; // switched while loading
    if (!bars.length) { closeChart(); $('#chart-host').innerHTML = '<p class="empty tv-fail">Waiting for the first prices.</p>'; return; }
    if (!chart) { $('#chart-host').replaceChildren(); buildChart($('#chart-host')); first = true; }
    candles.setData(bars.map((b) => ({ time: etSeconds(b.t), open: b.open, high: b.high, low: b.low, close: b.close })));
    drawTrades();
    if (first) chart.timeScale().setVisibleLogicalRange({ from: bars.length - Math.min(110, Math.round($('#chart-host').clientWidth / 7)), to: bars.length + 5 });
  } catch { /* keep the last paint */ }
}

/** Trades changed: redraw their lines and markers. */
export function showTrades(data) { book = data; drawTrades(); }

// ---- 2. TradingView index chart --------------------------------------------------
function showIndex(key) {
  const host = $('#chart-host');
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
}

function show(next) {
  if (next === view) return;
  view = next;
  closeChart();
  document.querySelectorAll('[data-chart]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.chart === view)));
  const index = view in INDEXES;
  $('#chart-note').textContent = index
    ? 'Index chart by TradingView, for watching only. It is not the futures contract, and no trade uses it.'
    : `Finished ${view} 5-minute bars the demo trades on, New York time.${view.startsWith('M') ? ` ${view} is priced from ${view.slice(1)}: same index, same tick.` : ''}`;
  if (index) return showIndex(view);
  $('#chart-host').innerHTML = '<p class="empty tv-fail">Loading bars...</p>';
  drawBars(view, true);
}

/** Contracts for the admin, the index for visitors. Call after signing in. */
export function pickChart() { show(isAdmin() ? 'MNQ' : 'nasdaq'); }

// ---- 3. Contract tiles -------------------------------------------------------------
const STATES = {
  live: ['is-live', 'On'], delayed: ['is-delayed', 'Delayed'], stale: ['is-off', 'Stopped'],
  closed: ['is-off', 'Market closed'], waiting: ['is-off', 'Waiting'], mismatch: ['is-bad', 'Blocked'],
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
    el('div', { class: 'ct-spec' }, `$${c.pointValue} per point${c.spec && !c.spec.match ? ' · TradingView disagrees' : ''}`),
  ]);
}

function feedLine(f) {
  if (f.contracts.some((c) => c.state === 'mismatch')) return 'TradingView reports a different contract size from the lab. That contract is blocked until this is fixed.';
  const from = f.source === 'tradingview' ? 'from your TradingView alert' : 'from a free public feed (CNBC)';
  const note = f.contracts[0]?.note || '';
  return {
    live: `Real futures prices ${from}, about a minute behind the market. Demo trades fill on them.`,
    delayed: `Real futures prices ${from}. ${note}`,
    stale: `${note}${f.free?.lastError && f.source !== 'tradingview' ? ' The lab keeps trying to reconnect.' : ''}`,
    closed: note,
    waiting: 'Waiting for the first prices. No demo trade can open until they arrive.',
  }[f.state] || '';
}

export async function refreshFeed() {
  let feed;
  try { feed = await api.feed(); } catch { return; } // keep the last paint
  $('#contracts').replaceChildren(...feed.contracts.map(tile));
  const [cls, text] = STATES[feed.state] || STATES.waiting;
  $('#feed-badge').className = `feed-badge ${cls}`;
  $('#feed-badge').textContent = `Prices: ${text.toLowerCase()}`;
  $('#feed-line').textContent = feedLine(feed) + (isAdmin() ? '' : ' Only the signed-in admin sees the numbers.');
}

// ---- 4. TradingView guide ------------------------------------------------------------
async function loadSetup() {
  const host = $('#paid-setup');
  if (host.dataset.loaded || !isAdmin()) return;
  try {
    const s = await api.feedSetup();
    host.dataset.loaded = '1';
    host.querySelector('#hook-url').textContent = s.webhookUrl;
    host.querySelector('#hook-script').textContent = s.script;
  } catch (e) { toast(e.message, 'bad'); }
}

export function startMarketPanel() {
  pickChart();
  document.querySelectorAll('[data-chart]').forEach((b) => b.addEventListener('click', () => show(b.dataset.chart)));
  $('#paid-setup').addEventListener('toggle', (e) => { if (e.target.open) loadSetup(); });
  document.querySelectorAll('[data-copy]').forEach((b) => b.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText($(b.dataset.copy).textContent); toast('Copied.', 'good'); }
    catch { toast('Copying was blocked. Select the text and copy it by hand.', 'bad'); }
  }));
  setInterval(() => { refreshFeed(); if (chart) drawBars(view, false); }, 20_000);
  return refreshFeed();
}
