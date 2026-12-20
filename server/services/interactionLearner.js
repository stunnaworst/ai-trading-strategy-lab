// =============================================================================
//  interactionLearner.js — PHASE 2, STEP 1: the first REAL learning increment on
//  top of the cross-input FOUNDATION (relationshipGraph + crossInputMonitor).
//
//  WHAT THIS DOES (honestly):
//   1. recordObservations(snapshot) — called once per watch-loop cycle. For each
//      hand-seeded relationship EDGE whose BOTH endpoints have a REAL price
//      reading in this cycle's macro snapshot, it writes ONE observed co-move
//      row into `interaction_observations` PER TRADING DAY (deduped), labelled
//      'OBSERVED'. It NEVER records from synthetic/illustrative readings, and it
//      ignores moves below a small epsilon (no directional signal). This is the
//      genuine data the foundation reserved an empty table for.
//
//   2. learnedInteractions() — aggregates those observations into a MEASURED
//      "agreement rate": of the distinct trading days we observed a pair, on how
//      many did the two instruments move in the direction the ILLUSTRATIVE prior
//      predicted? Crucially it stays WARMING_UP (emits NO learned number) until a
//      pair has observations on at least config.learning.minObservationDays
//      distinct trading days. Distinct DAYS — not 30-min cycles — are the sample
//      unit, so intraday autocorrelation cannot inflate the sample size.
//
//  WHY THIS IS HONEST:
//   - Every stored row is a REAL observed co-move (both sides REAL that cycle).
//   - The aggregate is a transparent, counted agreement rate, NOT a fabricated
//     correlation coefficient and NOT a trading signal.
//   - Nothing graduates from WARMING_UP until real data genuinely accumulates
//     over enough distinct days. Fresh install → everything reads WARMING_UP.
//   - lead-lag priors are recorded but NOT scored for same-cycle agreement
//     (a same-cycle sign says nothing about a lead-lag relationship).
//   - Fails closed: any error returns a safe, labelled degraded result and
//     NEVER throws into the watch loop. Not financial advice.
// =============================================================================
import { config } from '../config.js';
import { EDGES } from './relationshipGraphSeed.js';
import { easternIsoDate } from './marketClock.js';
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
//  recordObservations(snapshot) — write ≤1 OBSERVED row per edge per trading day.
//  Returns a small summary; never throws.
// ---------------------------------------------------------------------------
export function recordObservations(snapshot) {
  const L = config.learning || {};
  if (L.enabled === false) return { recorded: 0, skipped: 0, reason: 'learning disabled' };

  try {
    const readings = realReadings(snapshot);
    const symbols = Object.keys(readings);
    if (symbols.length < 2) {
      return { recorded: 0, skipped: 0, reason: 'fewer than 2 REAL readings this cycle' };
    }

    const today = easternIsoDate();           // ET trading day key
    const eps = Number(L.recordEpsilonPct ?? 0.05);

    // Dedupe: load recent observations once and note which (from|to) pairs we
    // already recorded TODAY, so repeated 30-min cycles don't double-count.
    const recent = loadInteractionObservations(400);
    const seenToday = new Set(
      recent
        .filter((r) => r.label === OBSERVED_LABEL && (r.windowLabel || '').startsWith(today))
        .map((r) => `${r.from}|${r.to}`),
    );

    let recorded = 0;
    let skipped = 0;

    for (const e of EDGES) {
      const key = `${e.from}|${e.to}`;
      if (seenToday.has(key)) { skipped++; continue; }

      const ra = readings[e.from];
      const rb = readings[e.to];
      if (!ra || !rb) { skipped++; continue; } // one side not REAL this cycle

      // Ignore near-flat moves — no honest directional signal to record.
      if (Math.abs(ra.changePct) < eps || Math.abs(rb.changePct) < eps) {
        skipped++;
        continue;
      }

      const obsDir = observedDirection(ra.changePct, rb.changePct);

      // Agreement vs the prior: 1 if the observed sign relation matches the
      // seeded direction, 0 if it contradicts it, null for lead-lag (a same-cycle
      // sign cannot confirm/deny a lead-lag prior — recorded but not scored).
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
        notes: `${e.from} ${ra.changePct}% / ${e.to} ${rb.changePct}% `
          + `→ observed ${obsDir} vs prior ${e.direction}`,
      });
      recorded++;
      seenToday.add(key);
    }

    return { recorded, skipped, day: today, realSymbols: symbols.length };
  } catch (err) {
    // Fail closed — never crash the watch loop over a learning write.
    return { recorded: 0, skipped: 0, error: err.message };
  }
}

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
      if (r.label !== OBSERVED_LABEL) continue;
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
      learned.push({
        ...base,
        label: 'OBSERVED_MEASURED',
        agreementRate,                               // 0..1 measured
        observations: scored.length,
        priorConsistent: prior ? agreementRate >= 0.5 : null,
        note: `Observed ${scored.length} scored co-moves over ${scoredDays} days; `
          + `moved in the prior-implied (${prior ? prior.direction : '?'}) direction `
          + `${Math.round(agreementRate * 100)}% of the time.`,
      });
    }

    learned.sort((a, b) => b.observations - a.observations);
    warming.sort((a, b) => b.scoredDays - a.scoredDays);

    return {
      ok: true,
      status: learned.length ? 'ACTIVE_MEASURED' : 'WARMING_UP',
      minObservationDays: minDays,
      totalObservations: safe(countInteractionObservations),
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
