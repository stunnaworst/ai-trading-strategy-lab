// =============================================================================
//  charts.js (frontend) — Price chart + strategy equity curve via Chart.js
//  (vendored locally as window.Chart). Dark-themed to match the design system.
// =============================================================================
import { $, el } from './api.js';

const AX = '#9aa7bd';
const GRID = 'rgba(255,255,255,0.05)';
let priceChart, equityChart;

const baseOpts = (titleCb) => ({
  responsive: true,
  maintainAspectRatio: false,
  interaction: { mode: 'index', intersect: false },
  plugins: {
    legend: { labels: { color: AX, boxWidth: 12, font: { size: 11 } } },
    tooltip: { callbacks: titleCb ? { label: titleCb } : {} },
  },
  scales: {
    x: { ticks: { color: AX, maxTicksLimit: 8, font: { size: 10 } }, grid: { color: GRID } },
    y: { ticks: { color: AX, font: { size: 10 } }, grid: { color: GRID } },
  },
});

/** Draw/redraw the price chart from result.series {t, c}. */
export function renderPriceChart(result) {
  const ctx = $('#price-chart');
  const { t, c } = result.series;
  if (priceChart) priceChart.destroy();
  priceChart = new window.Chart(ctx, {
    type: 'line',
    data: {
      labels: t,
      datasets: [{
        label: `${result.symbol} close (${result.dataSource})`,
        data: c,
        borderColor: '#5b8cff',
        backgroundColor: 'rgba(91,140,255,0.12)',
        fill: true, tension: 0.2, pointRadius: 0, borderWidth: 2,
      }],
    },
    options: baseOpts(),
  });
}

/** Populate the equity-curve strategy selector and draw the first one. */
export function initEquityChart(result) {
  const sel = $('#equity-strategy');
  sel.innerHTML = '';
  result.strategies.forEach((s) =>
    sel.append(el('option', { value: s.id }, `#${s.rank} ${s.name}`)));
  sel.onchange = () => drawEquity(result, sel.value);
  drawEquity(result, result.strategies[0]?.id);
}

function drawEquity(result, strategyId) {
  const strat = result.strategies.find((s) => s.id === strategyId);
  if (!strat) return;
  const ctx = $('#equity-chart');
  const curve = strat.equityCurve.map((v) => +(v * 100).toFixed(2)); // index 100 start
  const labels = curve.map((_, i) => i);
  if (equityChart) equityChart.destroy();
  equityChart = new window.Chart(ctx, {
    type: 'line',
    data: {
      labels,
      datasets: [{
        label: `${strat.name} — BACKTEST equity (start=100)`,
        data: curve,
        borderColor: '#7c5cff',
        backgroundColor: 'rgba(124,92,255,0.12)',
        fill: true, tension: 0.15, pointRadius: 0, borderWidth: 2,
      }],
    },
    options: baseOpts((item) => ` Equity: ${item.formattedValue}`),
  });
}
