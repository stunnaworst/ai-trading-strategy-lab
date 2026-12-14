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
  const real = s === 'yahoo' || s === 'real' || s === 'real-proxy';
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

  // ---- News-guard gate + Trade-allowed banner (skill Steps 1 & 6) ----------
  // HARD gate on NEW demo entries. Calendar basis is ILLUSTRATIVE/APPROXIMATE
  // (not a real Forex Factory red-folder feed) — labelled as such.
  const ng = w.newsGuard;
  if (ng) {
    const allowed = ng.tradeAllowed === 'YES';
    root.append(el('div', { class: `watch-block news-guard ${allowed ? 'ng-ok' : 'ng-block'}` }, [
      el('div', { class: 'section-label' }, [
        'News guard ',
        el('span', { class: `tag ${allowed ? 'tag-real' : 'tag-synthetic'}` },
          `TRADE ALLOWED: ${ng.tradeAllowed}`),
        el('span', { class: 'tag tag-demo' }, 'ILLUSTRATIVE CALENDAR'),
      ]),
      el('p', { class: 'hint' }, ng.reason || ''),
      ng.window
        ? el('p', { class: 'hint' }, `No-trade window (approx): ${ng.window.startET} – ${ng.window.endET}.`)
        : null,
      el('p', { class: 'hint' }, 'Basis: approximate recurring windows, NOT a real red-folder feed. Decision support only — not financial advice.'),
    ]));
  }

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
                    : el('span', { class: 'tag tag-synthetic' }, 'ILLUSTRATIVE'),
    ]),
    el('div', { class: 'watch-metrics' }, [
      metric((m.riskTilt || '—').toUpperCase(), 'Risk tilt',
        m.riskTilt === 'risk-on' ? 1 : m.riskTilt === 'risk-off' ? -1 : 0),
      metric(fmtPct(m.avgMegaCapMovePct), 'Avg mega-cap move', m.avgMegaCapMovePct),
    ]),
  ]);

  // Mega-cap rows.
  if ((m.megaCaps || []).length) {
    const rows = m.megaCaps.map((c) =>
      el('div', { class: 'watch-row' }, [
        el('span', { class: 'wr-sym' }, c.symbol),
        el('span', { class: `wr-move ${c.changePct > 0 ? 'bias-up' : c.changePct < 0 ? 'bias-down' : ''}` }, fmtPct(c.changePct)),
        c.likelyMovesNq ? el('span', { class: 'tag tag-backtest' }, 'NQ-mover') : el('span', {}, ''),
        sourcePill(c.source),
      ]));
    macroBlock.append(el('div', { class: 'watch-rows' }, rows));
  }

  // Cross-asset rows.
  if ((m.crossAsset || []).length) {
    macroBlock.append(el('div', { class: 'section-label sub' }, 'Cross-asset'));
    const rows = m.crossAsset.map((c) =>
      el('div', { class: 'watch-row' }, [
        el('span', { class: 'wr-sym' }, c.label),
        el('span', { class: `wr-move ${c.changePct > 0 ? 'bias-up' : c.changePct < 0 ? 'bias-down' : ''}` }, fmtPct(c.changePct)),
        sourcePill(c.source),
      ]));
    macroBlock.append(el('div', { class: 'watch-rows' }, rows));
  }

  // Next high-impact econ window.
  const next = m.nextHighImpact;
  macroBlock.append(el('p', { class: 'hint' },
    next ? `⏰ Next high-impact event: ${next.label} in ~${next.minutesAway} min (ET).`
         : 'No high-impact econ event imminent.'));
  root.append(macroBlock);

  // ---- Notable changes (what the loop just audited) ------------------------
  root.append(el('div', { class: 'watch-block' }, [
    el('div', { class: 'section-label' }, '🔔 Notable changes this tick'),
    (w.notable || []).length
      ? el('ul', { class: 'watch-notable' }, w.notable.map((n) => el('li', {}, n)))
      : el('p', { class: 'hint' }, 'No notable change on the latest tick — steady state.'),
  ]));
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
