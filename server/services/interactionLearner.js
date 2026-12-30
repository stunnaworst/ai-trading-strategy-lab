// =============================================================================
//  interactionLearner.js — PHASE 2, STEP 1: the first REAL learning increment on
//  top of the cross-input FOUNDATION (relationshipGraph + crossInputMonitor).
//
//  WHAT IT DOES
//   1. recordObservations(snapshot): once per trading day, near the cash close,
//      it notes whether related instruments moved the same way that day. It uses
//      REAL readings only: NQ and ES from the price feed, plus any macro reading
//      tagged REAL. Pairs without two real readings are skipped.
//   2. learnedInteractions(): counts on how many days a pair moved the way the
//      illustrative prior predicted. A pair stays WARMING_UP until it has
//      config.learning.minObservationDays distinct days.
//
//  The result is a counted agreement rate, not a correlation and not a signal.
//  Rows an earlier version recorded from generated prices are ignored.
//  Fails closed: errors never reach the watch loop. Not financial advice.
// =============================================================================
import { config } from '../config.js';
import { EDGES } from './relationshipGraphSeed.js';
import { easternIsoDate } from './marketClock.js';
import { sessionChangePct, feedStatus } from './tradingview.js';
import {
  insertInteractionObservation,
  loadInteractionObservations,
  countInteractionObservations,
} from '../store/db.js';

export const OBSERVED_LABEL = 'OBSERVED';
export const LEARNED_NOTE =
  'LEARNING (Phase 2): agreementRate is a MEASURED count over observed trading '
  + 'days — of the days we saw both instruments move, how often they moved in the '
  + 'prior-implied direction. It is NOT a correlation coefficient and NOT a trading '
  + 'signal. Pairs stay WARMING_UP until enough distinct days accumulate. '
  + 'Not financial advice.';

// ---------------------------------------------------------------------------
//  Map the symbols that actually carry a REAL reading in the watch snapshot to
//  the relationship-graph instrument symbols. Mega-cap tickers match the graph
//  1:1; cross-asset uses a small key→graph-symbol map (US5Y has no graph node).
// ---------------------------------------------------------------------------
const CROSS_ASSET_TO_GRAPH = {
  VIX: 'VIX',
  US10Y: 'US10Y',
  DXY: 'DXY',
  OIL: 'WTI',   // macro cross-asset key 'OIL' == graph instrument 'WTI'
  GOLD: 'GOLD',
  // US5Y intentionally omitted — not a node in the relationship graph.
};

/**
 * Build a { GRAPH_SYMBOL: { changePct, source } } map of ONLY the REAL readings
 * in this cycle's snapshot. Synthetic/illustrative/missing readings are skipped.
 */
function realReadings(snapshot) {
  const out = {};
  for (const s of ['NQ', 'ES']) {
    const pct = feedStatus(s).usable ? sessionChangePct(s) : null;
    if (pct != null) out[s] = { changePct: pct, source: 'Price feed' };
  }
  const macro = snapshot?.macro;
  if (!macro) return out;

  for (const m of macro.megaCaps || []) {
    // crossInputMonitor/relationshipGraph only know AAPL/MSFT/NVDA among caps;
    // other REAL caps simply have no edge and are harmlessly ignored below.
    if (m && m.source === 'REAL' && m.changePct != null && m.symbol) {
      out[m.symbol] = { changePct: m.changePct, source: 'macro.megaCaps(REAL)' };
    }
  }
  for (const c of macro.crossAsset || []) {
    if (c && c.source === 'REAL' && c.changePct != null) {
      const g = CROSS_ASSET_TO_GRAPH[c.key];
      if (g) out[g] = { changePct: c.changePct, source: 'macro.crossAsset(REAL)' };
    }
  }
  return out;
}

/** Same-cycle observed sign relation between two % moves. */
function observedDirection(a, b) {
  return (a >= 0) === (b >= 0) ? 'positive' : 'inverse';
}

// ---------------------------------------------------------------------------
//  recordObservations(snapshot): at most one row per pair per day. Never throws.
// ---------------------------------------------------------------------------
export async function recordObservations(snapshot) {
  const L = config.learning || {};
  if (L.enabled === false) return { recorded: 0, skipped: 0, reason: 'learning disabled' };
  // One reading a day, near the cash close, so it covers a full session.
  if (snapshot?.session?.subPhase !== 'MOC') return { recorded: 0, skipped: 0, reason: 'waiting for the close' };

  try {
    const readings = realReadings(snapshot);

    const today = easternIsoDate();           // ET trading day key
    const eps = Number(L.recordEpsilonPct ?? 0.05);

    // Dedupe: load recent observations once and note which (from|to) pairs we
    // already recorded TODAY, so repeated cycles don't double-count.
    const recent = loadInteractionObservations(600);
    const seenToday = new Set(
      recent
        .filter((r) => r.label === OBSERVED_LABEL && r.dataSource === 'real' && (r.windowLabel || '').startsWith(today))
        .map((r) => `${r.from}|${r.to}`),
    );

    let recorded = 0, skipped = 0;

    for (const e of EDGES) {
      const key = `${e.from}|${e.to}`;
      if (seenToday.has(key)) { skipped++; continue; }

      const ra = readings[e.from];
      const rb = readings[e.to];
      if (!ra || !rb) { skipped++; continue; } // one side has no reading at all

      // Ignore near-flat moves — no honest directional signal to record.
      if (Math.abs(ra.changePct) < eps || Math.abs(rb.changePct) < eps) { skipped++; continue; }

      const obsDir = observedDirection(ra.changePct, rb.changePct);

      // Agreement vs the prior: 1 match / 0 contradict / null for lead-lag.
      let agreement = null;
      if (e.direction === 'positive' || e.direction === 'inverse') {
        agreement = obsDir === e.direction ? 1 : 0;
      }

      insertInteractionObservation({
        from: e.from,
        to: e.to,
        direction: obsDir,
        observedScore: agreement,                         // 1 | 0 | null (lead-lag)
        windowLabel: `${today}|${snapshot?.session?.session || 'NA'}`,
        sourceIds: [ra.source, rb.source],
        label: OBSERVED_LABEL,
        dataSource: 'real',
        notes: `${e.from} ${round2(ra.changePct)}% / ${e.to} ${round2(rb.changePct)}% `
          + `→ observed ${obsDir} vs prior ${e.direction}`,
      });
      recorded++;
      seenToday.add(key);
    }

    return { recorded, skipped, day: today };
  } catch (err) {
    // Fail closed — never crash the watch loop over a learning write.
    return { recorded: 0, skipped: 0, error: err.message };
  }
}

function round2(v) { return v == null ? null : Math.round(v * 100) / 100; }

// ---------------------------------------------------------------------------
//  learnedInteractions() — aggregate observations into a MEASURED, WARMING_UP-
//  gated agreement rate per pair. Pure read; fails closed.
// ---------------------------------------------------------------------------
export function learnedInteractions() {
  const L = config.learning || {};
  const minDays = Number(L.minObservationDays ?? 10);

  try {
    const rows = loadInteractionObservations(Number(L.maxObservationsScan ?? 5000));
    const priorByPair = new Map(EDGES.map((e) => [`${e.from}|${e.to}`, e]));

    // Group OBSERVED rows by pair.
    const groups = new Map();
    for (const r of rows) {
      if (r.label !== OBSERVED_LABEL || (r.dataSource ?? 'real') !== 'real') continue;
      const key = `${r.from}|${r.to}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(r);
    }

    const learned = [];
    const warming = [];

    for (const [key, obs] of groups) {
      const prior = priorByPair.get(key) || null;
      // Distinct trading days = the honest sample size.
      const days = new Set(obs.map((o) => (o.windowLabel || '').split('|')[0]).filter(Boolean));
      const sampleDays = days.size;

      // Scored observations (lead-lag rows have observedScore null → excluded).
      const scored = obs.filter((o) => o.observedScore === 0 || o.observedScore === 1);
      const scoredDays = new Set(
        scored.map((o) => (o.windowLabel || '').split('|')[0]).filter(Boolean),
      ).size;

      const base = {
        from: key.split('|')[0],
        to: key.split('|')[1],
        priorDirection: prior ? prior.direction : null,
        priorStrength: prior ? prior.strengthPrior : null,
        observationDays: sampleDays,
        scoredDays,
        realObservations: obs.length,
      };

      if (scoredDays < minDays || scored.length === 0) {
        warming.push({
          ...base,
          label: 'WARMING_UP',
          needDays: minDays,
          note: `Need ${minDays} scored trading days; have ${scoredDays}.`,
        });
        continue;
      }

      const agreementRate = +(scored.reduce((s, o) => s + o.observedScore, 0) / scored.length).toFixed(3);
      const label = 'OBSERVED_MEASURED';
      learned.push({
        ...base,
        label,
        learnedBasis: 'Measured from real observations.',
        agreementRate,                               // 0..1 measured
        observations: scored.length,
        priorConsistent: prior ? agreementRate >= 0.5 : null,
        note: `Observed ${scored.length} scored co-moves `
          + `over ${scoredDays} days; moved in the `
          + `prior-implied (${prior ? prior.direction : '?'}) direction `
          + `${Math.round(agreementRate * 100)}% of the time.`,
      });
    }

    learned.sort((a, b) => b.observations - a.observations);
    warming.sort((a, b) => b.scoredDays - a.scoredDays);

    const realObservations = rows.filter((r) => r.label === OBSERVED_LABEL && (r.dataSource ?? 'real') === 'real').length;

    return {
      ok: true,
      status: learned.length ? 'ACTIVE_MEASURED' : 'WARMING_UP',
      minObservationDays: minDays,
      totalObservations: realObservations,
      realObservations,
      ignoredGenerated: (safe(countInteractionObservations) || 0) - realObservations,
      pairsMeasured: learned.length,
      pairsWarmingUp: warming.length,
      learned,
      warming,
      note: LEARNED_NOTE,
    };
  } catch (err) {
    return {
      ok: false,
      status: 'DEGRADED',
      error: err.message,
      learned: [],
      warming: [],
      note: LEARNED_NOTE,
    };
  }
}

function safe(fn) { try { return fn(); } catch { return null; } }
