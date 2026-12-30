// =============================================================================
//  market.js (frontend) — the Market panel.
//
//   1. Four charts, MNQ, NQ, MES and ES, on the bars the demo trades on (admin
//      only). Every trade is drawn on its contract's chart (tradeBoxes.js).
//      Drawn with TradingView's open-source Lightweight Charts, in /vendor.
//   2. TradingView's own embedded charts of the two INDEXES, which is what
//      visitors see. TradingView does not allow CME futures in embedded charts.
//   3. The price-feed line and the TradingView guide.
// =============================================================================
import { api, $, el, fmtPrice, fmtPct, fmtPnl, toast } from './api.js?v=4';
import { isAdmin } from './admin.js?v=3';
import { TradeBoxes } from './tradeBoxes.js?v=1';

const WIDGET = 'https://s3.tradingview.com/external-embedding/embed-widget-advanced-chart.js';
const INDEXES = { 'Nasdaq-100': 'CAPITALCOM:US100', 'S&P 500': 'CAPITALCOM:US500' };
const NAMES = { MNQ: 'Micro Nasdaq-100', NQ: 'E-mini Nasdaq-100', MES: 'Micro S&P 500', ES: 'E-mini S&P 500' };
const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

let view = null;       // 'futures' | 'index'
let panes = [];        // one per futures chart
let specs = {};        // contract facts from the price feed
let book = { positions: [] };
let bookLoaded = false;

// ---- 1. Futures charts ---------------------------------------------------------
// The library labels times in UTC, so times are shifted to read as New York time.
const etParts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' });
function etSeconds(ms) {
  const p = Object.fromEntries(etParts.formatToParts(ms).map((x) => [x.type, Number(x.value)]));
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) / 1000;
}
const clock = (ms) => new Date(ms).toLocaleTimeString('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit' });

function makePane(symbol) {
  const pane = {
    symbol, bars: [], chart: null,
    host: el('div', { class: 'chart-box' }, el('p', { class: 'empty tv-fail' }, 'Loading bars...')),
    price: el('div', { class: 'cc-price' }), state: el('span', { class: 'ct-state' }), trades: el('div', { class: 'cc-trades' }),
  };
  const size = el('button', { type: 'button', class: 'btn btn-sm cc-size', 'aria-pressed': 'false', 'aria-label': `Enlarge the ${symbol} chart` }, 'Enlarge');
  size.addEventListener('click', () => {
    const big = pane.root.classList.toggle('is-big');
    size.textContent = big ? 'Shrink' : 'Enlarge';
    size.setAttribute('aria-pressed', String(big));
    size.setAttribute('aria-label', `${big ? 'Shrink' : 'Enlarge'} the ${symbol} chart`);
    requestAnimationFrame(() => requestAnimationFrame(() => frame(pane)));
  });
  pane.root = el('article', { class: 'chart-card', 'aria-label': `${symbol} chart` }, [
    el('header', { class: 'cc-head' }, [
      el('div', { class: 'cc-name' }, [el('h3', {}, symbol), el('span', {}, NAMES[symbol])]),
      pane.price, pane.state, size,
    ]),
    pane.host, pane.trades,
  ]);
  return pane;
}

function buildChart(pane) {
  const LW = window.LightweightCharts;
  pane.host.replaceChildren();
  pane.chart = LW.createChart(pane.host, {
    autoSize: true,
    layout: { background: { color: css('--surface') }, textColor: css('--text-dim'), fontFamily: css('--font'), fontSize: 11 },
    grid: { vertLines: { visible: false }, horzLines: { color: css('--border-soft') } },
    rightPriceScale: { borderVisible: false }, timeScale: { borderColor: css('--border-soft'), timeVisible: true, secondsVisible: false, rightOffset: 6, minBarSpacing: 1 },
    crosshair: { mode: LW.CrosshairMode.Normal },
    handleScroll: { mouseWheel: false, vertTouchDrag: false }, handleScale: { mouseWheel: false }, // let the page scroll
  });
  pane.candles = pane.chart.addSeries(LW.CandlestickSeries, {
    upColor: css('--good'), downColor: css('--bad'), wickUpColor: css('--good'), wickDownColor: css('--bad'), borderVisible: false,
    priceFormat: { type: 'price', precision: 2, minMove: 0.25 },
  });
  pane.boxes = new TradeBoxes({ good: css('--good'), bad: css('--bad'), text: css('--text'), bg: css('--surface') }, css('--font'));
  pane.candles.attachPrimitive(pane.boxes);
}

/** The bar a moment falls in, counting from the oldest one. */
function barAt(pane, ms) {
  let i = pane.bars.length - 1;
  while (i > 0 && pane.bars[i].t > ms) i -= 1;
  return i;
}

const tradesOn = (symbol) => book.positions.filter((p) => p.symbol === symbol);
const exitTime = (p) => Date.parse(p.closedAt) - 60_000; // the finished bar that closed it
const pnlOf = (p) => (p.status === 'open' ? p.unrealizedPnl : p.pnl) ?? 0;

function drawTrades(pane) {
  const mine = tradesOn(pane.symbol);
  const perPoint = specs[pane.symbol]?.pointValue;
  if (pane.chart && pane.bars.length) {
    pane.boxes.set(mine.filter((p) => p.closedAt == null || exitTime(p) >= pane.bars[0].t).map((p) => {
      const open = p.status === 'open';
      const from = barAt(pane, p.fillBarT || Date.parse(p.openedAt));
      // The risk already includes fees; take the same fees off the target.
      const fees = perPoint ? p.riskAmount - (p.entry - p.stop) * p.qty * perPoint : 0;
      const win = perPoint ? ` ${fmtPnl(Math.round((p.takeProfit - p.entry) * p.qty * perPoint - fees))}` : '';
      return {
        from, to: open ? Math.max(pane.bars.length + 2, from + 8) : Math.max(barAt(pane, exitTime(p)), from + 1),
        entry: p.entry, stop: p.stop, target: p.takeProfit, exit: p.exit, open, pnl: pnlOf(p),
        labels: {
          entry: `Bought ${p.qty} at ${fmtPrice(p.entry)}`, target: `Target ${fmtPrice(p.takeProfit)}${win}`,
          stop: `Stop ${fmtPrice(p.stop)} ${fmtPnl(-Math.round(p.riskAmount))}`, result: `${p.qty} ${p.symbol} ${fmtPnl(Math.round(p.pnl))}`,
        },
      };
    }));
  }
  // One button per trade: it moves the chart to that trade.
  const key = mine.map((p) => `${p.id}${p.status}${Math.round(pnlOf(p))}`).join();
  if (pane.key === key) return;
  pane.key = key;
  pane.trades.replaceChildren(...(mine.length ? mine.slice(-6).reverse().map((p) => {
    const pnl = pnlOf(p);
    const b = el('button', { type: 'button', class: 'trade-chip', title: 'Show this trade on the chart' }, [
      el('span', {}, `${clock(Date.parse(p.openedAt))} · ${p.qty} bought${p.status === 'open' ? ' · open' : ''}`),
      el('strong', { class: pnl > 0 ? 'm-good' : pnl < 0 ? 'm-bad' : '' }, fmtPnl(Math.round(pnl))),
    ]);
    b.addEventListener('click', () => {
      if (!pane.chart) return;
      const from = barAt(pane, p.fillBarT || Date.parse(p.openedAt));
      const to = p.status === 'open' ? pane.bars.length : barAt(pane, exitTime(p));
      const pad = Math.max(12, Math.round((to - from) * 0.6));
      pane.chart.timeScale().setVisibleLogicalRange({ from: from - pad, to: to + pad });
    });
    return b;
  }) : [el('span', { class: 'cc-none' }, 'No trades on this contract yet.')]));
}

/** Newest bars, reaching back to the last day's trades when they fit. */
function frame(pane) {
  if (!pane.chart || !pane.bars.length) return;
  const n = pane.bars.length;
  const width = pane.host.clientWidth;
  let from = n - Math.round(width / 7);
  const recent = tradesOn(pane.symbol).map((p) => p.fillBarT || Date.parse(p.openedAt)).filter((t) => t > Date.now() - 20 * 3600_000);
  if (recent.length) from = Math.max(n - Math.round(width / 3), Math.min(from, barAt(pane, Math.min(...recent)) - 8));
  pane.chart.timeScale().setVisibleLogicalRange({ from, to: n + 6 });
}

async function drawPane(pane) {
  try {
    const { bars } = await api.bars(pane.symbol, '5m');
    if (!panes.includes(pane)) return; // the view changed while loading
    if (!bars.length) { if (!pane.chart) pane.host.firstChild.textContent = 'Waiting for the first prices.'; return; }
    const first = !pane.chart;
    if (first) buildChart(pane);
    pane.bars = bars;
    pane.candles.setData(bars.map((b) => ({ time: etSeconds(b.t), open: b.open, high: b.high, low: b.low, close: b.close })));
    drawTrades(pane);
    if (first) frame(pane);
  } catch (e) {
    if (!pane.chart) pane.host.replaceChildren(el('p', { class: 'empty tv-fail' }, `The chart could not load (${e.message}). It tries again every 20 seconds.`));
  }
}

/** Trades changed: redraw them on every chart. */
export function showTrades(data) {
  const first = !bookLoaded;
  book = data; bookLoaded = true;
  panes.forEach((p) => { drawTrades(p); if (first) frame(p); });
}

// ---- 2. TradingView index charts -------------------------------------------------
function indexCard(name, symbol) {
  const script = document.createElement('script');
  script.src = WIDGET; script.async = true;
  script.textContent = JSON.stringify({
    autosize: true, symbol, interval: '5', theme: 'dark', style: '1',
    timezone: 'America/New_York', locale: 'en', allow_symbol_change: false,
    backgroundColor: '#13161a', gridColor: 'rgba(44,50,58,0.45)',
    hide_top_toolbar: true, hide_side_toolbar: true, hide_volume: true, save_image: false, calendar: false,
  });
  // TradingView resizes its own container, so it gets an inner one.
  const host = el('div', { class: 'chart-box' }, el('div', { class: 'tradingview-widget-container' }, [el('div', { class: 'tradingview-widget-container__widget' }), script]));
  script.onerror = () => { host.innerHTML = '<p class="empty tv-fail">The TradingView chart could not load. The price feed does not depend on it.</p>'; };
  return el('article', { class: 'chart-card', 'aria-label': `${name} chart` }, [
    el('header', { class: 'cc-head' }, el('div', { class: 'cc-name' }, el('h3', {}, name))), host,
  ]);
}

function show(next) {
  if (next === view) return;
  view = next;
  panes.forEach((p) => p.chart?.remove());
  panes = [];
  document.querySelectorAll('[data-view]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.view === view)));
  $('#chart-note').textContent = view === 'index'
    ? 'Index charts by TradingView, for watching only. They are not the futures contracts, and no trade uses them.'
    : 'Finished 5-minute bars, New York time. Green runs from entry to target, red from entry to stop. MNQ is priced from NQ and MES from ES. The agent trades MNQ and MES.';
  if (view === 'index') { $('#charts').replaceChildren(...Object.entries(INDEXES).map(([n, s]) => indexCard(n, s))); return; }
  panes = Object.keys(NAMES).map(makePane);
  $('#charts').replaceChildren(...panes.map((p) => p.root));
  paintHeads();
  panes.forEach((p) => { drawTrades(p); drawPane(p); });
}

/** The four contracts for the admin, the indexes for visitors. Call after signing in. */
export function pickChart() { show(isAdmin() ? 'futures' : 'index'); }

// ---- 3. Price feed -------------------------------------------------------------------
const STATES = {
  live: ['is-live', 'On'], delayed: ['is-delayed', 'Delayed'], stale: ['is-off', 'Stopped'],
  closed: ['is-off', 'Market closed'], waiting: ['is-off', 'Waiting'], mismatch: ['is-bad', 'Blocked'],
};

function paintHeads() {
  for (const p of panes) {
    const c = specs[p.symbol];
    if (!c) continue;
    const [cls, text] = STATES[c.state] || STATES.waiting;
    p.root.classList.remove('is-live', 'is-delayed', 'is-off', 'is-bad');
    p.root.classList.add(cls);
    p.state.textContent = text; p.state.title = c.note || '';
    p.price.replaceChildren(...(c.price == null ? [] : [
      el('strong', {}, fmtPrice(c.price)),
      el('span', { class: c.changePct > 0 ? 'm-good' : c.changePct < 0 ? 'm-bad' : '' }, fmtPct(c.changePct)),
    ]));
  }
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
  specs = Object.fromEntries(feed.contracts.map((c) => [c.symbol, c]));
  paintHeads(); panes.forEach(drawTrades);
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
  document.querySelectorAll('[data-view]').forEach((b) => b.addEventListener('click', () => show(b.dataset.view)));
  $('#paid-setup').addEventListener('toggle', (e) => { if (e.target.open) loadSetup(); });
  document.querySelectorAll('[data-copy]').forEach((b) => b.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText($(b.dataset.copy).textContent); toast('Copied.', 'good'); }
    catch { toast('Copying was blocked. Select the text and copy it by hand.', 'bad'); }
  }));
  setInterval(() => { refreshFeed(); panes.forEach(drawPane); }, 20_000);
  return refreshFeed();
}
