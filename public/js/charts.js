// =============================================================================
//  charts.js (frontend) — Price chart + strategy equity curve via Chart.js
//  (vendored locally as window.Chart). Dark-themed to match the design system.
// =============================================================================
import { $, el } from './api.js';

// Colours come from the CSS tokens so charts follow the theme in styles.css.
const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const AX = css('--text-dim');
const GRID = css('--border-soft');
window.Chart.defaults.font.family = css('--font');
let priceChart, equityChart;

const baseOpts = (titleCb) => ({
  responsive: true,
  maintainAspectRatio: false,
  interaction: { mode: 'index', intersect: false },
  plugins: {
    legend: { align: 'start', labels: { color: css('--text-muted'), boxWidth: 12, boxHeight: 2, font: { size: 12 } } },
    tooltip: { backgroundColor: css('--bg-elev-2'), borderColor: css('--border'), borderWidth: 1, cornerRadius: 4, padding: 10, displayColors: false, callbacks: titleCb ? { label: titleCb } : {} },
  },
  scales: {
    x: { ticks: { color: AX, maxTicksLimit: 8, maxRotation: 0, font: { size: 11 } }, grid: { display: false }, border: { color: GRID } },
    y: { position: 'right', ticks: { color: AX, maxTicksLimit: 6, font: { size: 11 } }, grid: { color: GRID }, border: { display: false } },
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
        borderColor: css('--accent'),
        backgroundColor: 'rgba(116,170,255,0.07)',
        fill: true, tension: 0.2, pointRadius: 0, borderWidth: 1.5,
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
        borderColor: css('--backtest'),
        backgroundColor: 'rgba(176,164,245,0.07)',
        fill: true, tension: 0.15, pointRadius: 0, borderWidth: 1.5,
      }],
    },
    options: baseOpts((item) => ` Equity: ${item.formattedValue}`),
  });
}
