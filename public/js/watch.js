// =============================================================================
//  watch.js (frontend) — the Live Watch panel (B6).
//
//  Polls GET /api/market/watch (the background watch-loop snapshot) and paints:
//   - the session + adaptive cadence,
//   - the overall market bias (breadth + macro),
//   - the DEMO breadth internals ($ADD / $VOLD / $TICK proxies, clearly labelled),
//   - the macro read (risk tilt, cross-asset, mega-cap moves — REAL vs ILLUSTRATIVE),
//   - flagged NQ-movers + the next high-impact econ window,
//   - the most recent "notable changes" the loop audited.
//
//  Honesty labels are first-class: breadth is always tagged DEMO-PROXY, and each
//  mega-cap / cross-asset row shows whether its number is REAL or ILLUSTRATIVE.
// =============================================================================
import { api, $, el, fmtPct } from './api.js';

// Small helper: a REAL / ILLUSTRATIVE source pill for a data point.
function sourcePill(source) {
  const s = String(source || '').toLowerCase();
  if (s === 'unavailable' || s === 'none') return el('span', { class: 'tag tag-none' }, 'NO FEED');
  const real = s === 'real' || s === 'real-proxy';
  return el('span', { class: `tag ${real ? 'tag-real' : 'tag-synthetic'}` },
    real ? 'REAL' : 'ILLUSTRATIVE');
}

// Bias → colour class.
function biasClass(b) {
  return b === 'bullish' ? 'bias-up' : b === 'bearish' ? 'bias-down' : 'bias-flat';
}

function render(w) {
  const root = $('#live-watch');
  if (!root) return;
  if (!w) {
    root.innerHTML = '<p class="empty">Watch loop is warming up… the first snapshot appears within a few seconds.</p>';
    return;
  }
  root.innerHTML = '';

  // ---- Top row: session + market bias + last-updated -----------------------
  const cadence = w.cadenceMs ? `${Math.round(w.cadenceMs / 1000)}s cadence` : '';
  root.append(el('div', { class: 'watch-top' }, [
    el('div', { class: 'watch-chip' }, [
      el('span', { class: 'watch-k' }, 'Session'),
      el('span', { class: 'watch-v' }, `${w.session?.session || '—'}${w.session?.subPhase ? ' · ' + w.session.subPhase : ''}`),
    ]),
    el('div', { class: 'watch-chip' }, [
      el('span', { class: 'watch-k' }, 'Market bias'),
      el('span', { class: `watch-v ${biasClass(w.marketBias)}` }, (w.marketBias || '—').toUpperCase()),
    ]),
    el('div', { class: 'watch-chip' }, [
      el('span', { class: 'watch-k' }, 'Updated'),
      el('span', { class: 'watch-v' }, `tick #${w.tick} · ${cadence}`),
    ]),
  ]));

  // NOTE: the news-guard STILL runs server-side as a HARD gate on new demo
  // entries, and the Step-6 decision-support object is still returned from
  // /api/market/watch (w.newsGuard / w.decisionSupport). We intentionally do NOT
  // render a "TRADE ALLOWED" banner here — the Watch panel keeps its original,
  // pre-news-guard look; the backend behaviour is unchanged.

  // ---- Breadth internals (DEMO proxy) --------------------------------------
  const b = w.breadth || {};
  root.append(el('div', { class: 'watch-block' }, [
    el('div', { class: 'section-label' }, [
      'Breadth internals ',
      el('span', { class: 'tag tag-demo' }, 'DEMO-PROXY'),
    ]),
    el('div', { class: 'watch-metrics' }, [
      metric(`${b.bias || '—'}`, 'Bias', biasClass(b.bias)),
      metric(fmtNumSafe(b.addProxy, 0), '$ADD proxy'),
      metric(fmtNumSafe(b.voldProxyM, 0) + 'M', '$VOLD proxy'),
      metric(fmtNumSafe(b.tickProxy, 0), '$TICK proxy'),
      metric(b.confirming ? 'yes' : 'no', 'Confirming'),
    ]),
    el('p', { class: 'hint' }, b.note || ''),
  ]));

  // ---- Macro read ----------------------------------------------------------
  const m = w.macro || {};
  const macroBlock = el('div', { class: 'watch-block' }, [
    el('div', { class: 'section-label' }, [
      'Macro & mega-cap read ',
      m.anyRealData ? el('span', { class: 'tag tag-real' }, 'REAL data present')
                    : el('span', { class: 'tag tag-none' }, 'NO PRICE FEED'),
    ]),
    el('div', { class: 'watch-metrics' }, [
      metric((m.riskTilt || '—').toUpperCase(), 'Risk tilt',
        m.riskTilt === 'risk-on' ? 1 : m.riskTilt === 'risk-off' ? -1 : 0),
      metric(fmtPct(m.avgMegaCapMovePct), 'Avg mega-cap move', m.avgMegaCapMovePct),
    ]),
  ]);

  // Mega-cap rows.
  if ((m.megaCaps || []).length) {
    const rows = m.megaCaps.filter(hasMove).map((c) =>
      el('div', { class: 'watch-row' }, [
        el('span', { class: 'wr-sym' }, c.symbol),
        el('span', { class: `wr-move ${c.changePct > 0 ? 'bias-up' : c.changePct < 0 ? 'bias-down' : ''}` }, fmtPct(c.changePct)),
        c.likelyMovesNq ? el('span', { class: 'tag tag-backtest' }, 'NQ-mover') : el('span', {}, ''),
        sourcePill(c.source),
      ]));
    macroBlock.append(el('div', { class: 'watch-rows' }, rows));
    macroBlock.append(noFeedLine('Mega-caps', m.megaCaps.filter((c) => !hasMove(c)).map((c) => c.symbol)));
  }

  // Cross-asset rows.
  if ((m.crossAsset || []).length) {
    const rows = m.crossAsset.filter(hasMove).map((c) =>
      el('div', { class: 'watch-row' }, [
        el('span', { class: 'wr-sym' }, c.label),
        el('span', { class: `wr-move ${c.changePct > 0 ? 'bias-up' : c.changePct < 0 ? 'bias-down' : ''}` }, fmtPct(c.changePct)),
        el('span', {}, ''),
        sourcePill(c.source),
      ]));
    macroBlock.append(el('div', { class: 'watch-rows' }, rows));
    macroBlock.append(noFeedLine('Cross-asset', m.crossAsset.filter((c) => !hasMove(c)).map((c) => c.label)));
  }

  // Next high-impact econ window.
  const next = m.nextHighImpact;
  macroBlock.append(el('p', { class: 'hint' },
    next ? `Next high-impact event: ${next.label} in ~${next.minutesAway} min (ET).`
         : 'No high-impact econ event imminent.'));
  root.append(macroBlock);

  // ---- Notable changes (what the loop just audited) ------------------------
  root.append(el('div', { class: 'watch-block' }, [
    el('div', { class: 'section-label' }, 'Notable changes this tick'),
    (w.notable || []).length
      ? el('ul', { class: 'watch-notable' }, w.notable.map((n) => el('li', {}, n)))
      : el('p', { class: 'hint' }, 'No notable change on the latest tick — steady state.'),
  ]));
}

// Instruments with no reading are named on one line instead of a row of dashes each.
const hasMove = (c) => c.changePct != null;
function noFeedLine(group, names) {
  if (!names.length) return '';
  return el('p', { class: 'no-feed' }, [
    `${group}: waiting for a price feed`, el('span', { class: 'syms' }, names.join(', ')),
  ]);
}

// Small local formatters (keep this module self-contained).
function fmtNumSafe(v, d = 2) { return v == null ? '—' : Number(v).toFixed(d); }
function metric(val, label, colorBy) {
  const cls = colorBy == null || colorBy === '' ? '' :
    (colorBy === 'bias-up' || colorBy > 0) ? 'm-good' :
    (colorBy === 'bias-down' || colorBy < 0) ? 'm-bad' : '';
  return el('div', { class: 'metric' }, [
    el('div', { class: `m-val ${cls}` }, String(val)),
    el('div', { class: 'm-label' }, label),
  ]);
}

async function refresh() {
  try { render(await api.watch()); } catch { /* transient — keep last paint */ }
}

/** Start the Live Watch panel (immediate paint, then poll ~20s). */
export function startWatchPanel() {
  refresh();
  setInterval(refresh, 20_000);
}
