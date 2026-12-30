// =============================================================================
//  charts.js (frontend) — The bars used in a run, drawn with Chart.js
//  (vendored locally as window.Chart). Colours follow the CSS tokens.
// =============================================================================
import { $ } from './api.js?v=2';

// Colours come from the CSS tokens so charts follow the theme in styles.css.
const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const AX = css('--text-dim');
const GRID = css('--border-soft');
window.Chart.defaults.font.family = css('--font');
let priceChart;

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

const etLabel = (iso) => new Date(iso).toLocaleTimeString('en-US', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hour12: false });

/** Draw/redraw the price chart from result.series {t, c}. */
export function renderPriceChart(result) {
  const ctx = $('#price-chart');
  const { t, c } = result.series;
  if (priceChart) priceChart.destroy();
  priceChart = new window.Chart(ctx, {
    type: 'line',
    data: {
      labels: t.map(etLabel),
      datasets: [{
        label: `${result.symbol} ${result.timeframe} close, TradingView`,
        data: c,
        borderColor: css('--accent'),
        backgroundColor: 'rgba(116,170,255,0.07)',
        fill: true, tension: 0.2, pointRadius: 0, borderWidth: 1.5,
      }],
    },
    options: baseOpts(),
  });
}
