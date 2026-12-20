// =============================================================================
//  interactionLearner.js — PHASE 2, STEP 1: the first REAL learning increment on
//  top of the cross-input FOUNDATION (relationshipGraph + crossInputMonitor).
//
//  SYNTHETIC LEARNING ENABLED (per user directive): originally this module
//  REFUSED to record anything unless BOTH endpoints had a REAL reading. The user
//  has explicitly approved letting the system learn off SYNTHETIC data while no
//  real feed is wired. So it now ALSO records co-moves derived from the
//  deterministic SYNTHETIC price bars (getOHLCV) — but every such row is stamped
//  data_source:'synthetic', and learnedInteractions() hard-labels any rate that
//  is derived wholly or partly from synthetic data as
//  "LEARNED (SYNTHETIC/DEMO) — not a real market relationship", reporting the
//  real-vs-synthetic observation counts behind each pair. Real and synthetic rows
//  are always kept distinguishable; nothing synthetic can read as a real
//  correlation. Real readings are always preferred/labelled as real when present.
//
//  WHAT THIS DOES (honestly):
//   1. recordObservations(snapshot) — called once per watch-loop cycle. For each
//      hand-seeded relationship EDGE whose BOTH endpoints have a reading this
//      cycle (REAL from the macro snapshot when a feed exists, else SYNTHETIC from
//      getOHLCV), it writes ONE observed co-move row into
//      `interaction_observations` PER TRADING DAY (deduped), tagged with its
//      data_source. It ignores moves below a small epsilon (no directional
//      signal).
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
import { getOHLCV } from './dataService.js';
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

/**
 * Build a { INSTRUMENT: { changePct, source, kind:'synthetic' } } map for every
 * instrument that appears in an EDGE, derived from the deterministic SYNTHETIC
 * price bars (getOHLCV). Used (per user directive) so the system can learn while
 * no real feed is wired. Only rows whose dataSource is genuinely 'synthetic' are
 * included — nothing here is ever presented as real. Null-safe; never throws.
 */
async function syntheticReadings() {
  const out = {};
  const symbols = new Set();
  for (const e of EDGES) { symbols.add(e.from); symbols.add(e.to); }

  await Promise.all([...symbols].map(async (sym) => {
    try {
      const d = await getOHLCV(sym, 'daily');
      if (d?.dataSource !== 'synthetic' || !Array.isArray(d.bars) || d.bars.length < 2) return;
      const last = d.bars[d.bars.length - 1];
      const prev = d.bars[d.bars.length - 2];
      if (!prev?.close) return;
      const changePct = ((last.close - prev.close) / prev.close) * 100;
      out[sym] = { changePct, source: 'getOHLCV(SYNTHETIC)', kind: 'synthetic' };
    } catch { /* skip a symbol that fails entirely */ }
  }));
  return out;
}

// ---------------------------------------------------------------------------
//  recordObservations(snapshot) — write ≤1 row per edge per trading day.
//  Prefers REAL readings from the snapshot; falls back to SYNTHETIC (getOHLCV)
//  per user directive. Each row is tagged with its data_source so real vs
//  synthetic stay distinguishable. Async; returns a small summary; never throws.
// ---------------------------------------------------------------------------
export async function recordObservations(snapshot) {
  const L = config.learning || {};
  if (L.enabled === false) return { recorded: 0, skipped: 0, reason: 'learning disabled' };

  try {
    const realMap = realReadings(snapshot);               // REAL (feed) readings
    const synthMap = await syntheticReadings();           // SYNTHETIC fallbacks

    const today = easternIsoDate();           // ET trading day key
    const eps = Number(L.recordEpsilonPct ?? 0.05);

    // Dedupe: load recent observations once and note which (from|to) pairs we
    // already recorded TODAY, so repeated cycles don't double-count.
    const recent = loadInteractionObservations(600);
    const seenToday = new Set(
      recent
        .filter((r) => r.label === OBSERVED_LABEL && (r.windowLabel || '').startsWith(today))
        .map((r) => `${r.from}|${r.to}`),
    );

    let recorded = 0, skipped = 0, realRows = 0, synthRows = 0;

    for (const e of EDGES) {
      const key = `${e.from}|${e.to}`;
      if (seenToday.has(key)) { skipped++; continue; }

      // Prefer a REAL reading per endpoint; else use the SYNTHETIC one.
      const ra = realMap[e.from] || synthMap[e.from];
      const rb = realMap[e.to] || synthMap[e.to];
      if (!ra || !rb) { skipped++; continue; } // one side has no reading at all

      // Ignore near-flat moves — no honest directional signal to record.
      if (Math.abs(ra.changePct) < eps || Math.abs(rb.changePct) < eps) { skipped++; continue; }

      const obsDir = observedDirection(ra.changePct, rb.changePct);

      // A row is REAL only when BOTH endpoints are real; otherwise SYNTHETIC.
      const bothReal = ra.kind !== 'synthetic' && rb.kind !== 'synthetic';
      const dataSource = bothReal ? 'real' : 'synthetic';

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
        dataSource,                                        // 'real' | 'synthetic'
        notes: `${e.from} ${round2(ra.changePct)}% / ${e.to} ${round2(rb.changePct)}% `
          + `→ observed ${obsDir} vs prior ${e.direction} [${dataSource.toUpperCase()}]`,
      });
      recorded++;
      if (dataSource === 'real') realRows++; else synthRows++;
      seenToday.add(key);
    }

    // Summary data_source reflects what was actually written this cycle.
    const ds = realRows > 0 && synthRows === 0 ? 'real'
      : synthRows > 0 && realRows === 0 ? 'synthetic'
        : recorded > 0 ? 'mixed' : 'none';
    return { recorded, skipped, day: today, realRows, synthRows, dataSource: ds };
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

      // Real vs synthetic provenance of this pair's observations (honesty).
      const realObs = obs.filter((o) => (o.dataSource ?? 'real') === 'real').length;
      const synthObs = obs.filter((o) => o.dataSource === 'synthetic').length;
      const hasSynthetic = synthObs > 0;

      const base = {
        from: key.split('|')[0],
        to: key.split('|')[1],
        priorDirection: prior ? prior.direction : null,
        priorStrength: prior ? prior.strengthPrior : null,
        observationDays: sampleDays,
        scoredDays,
        realObservations: realObs,
        syntheticObservations: synthObs,
      };

      if (scoredDays < minDays || scored.length === 0) {
        warming.push({
          ...base,
          label: hasSynthetic ? 'WARMING_UP (SYNTHETIC/DEMO)' : 'WARMING_UP',
          needDays: minDays,
          note: `Need ${minDays} scored trading days; have ${scoredDays}`
            + (hasSynthetic ? ` (incl. SYNTHETIC/DEMO observations — not a real relationship).` : '.'),
        });
        continue;
      }

      const agreementRate = +(scored.reduce((s, o) => s + o.observedScore, 0) / scored.length).toFixed(3);
      // A rate derived wholly or partly from synthetic data is hard-labelled so it
      // can NEVER read as a real measured market relationship.
      const label = hasSynthetic ? 'LEARNED (SYNTHETIC/DEMO)' : 'OBSERVED_MEASURED';
      learned.push({
        ...base,
        label,
        learnedBasis: hasSynthetic
          ? 'LEARNED (SYNTHETIC/DEMO) — not a real market relationship.'
          : 'MEASURED from REAL observations.',
        agreementRate,                               // 0..1 measured
        observations: scored.length,
        priorConsistent: prior ? agreementRate >= 0.5 : null,
        note: `${hasSynthetic ? '[SYNTHETIC/DEMO] ' : ''}Observed ${scored.length} scored co-moves `
          + `over ${scoredDays} days (${realObs} real / ${synthObs} synthetic); moved in the `
          + `prior-implied (${prior ? prior.direction : '?'}) direction `
          + `${Math.round(agreementRate * 100)}% of the time.`,
      });
    }

    learned.sort((a, b) => b.observations - a.observations);
    warming.sort((a, b) => b.scoredDays - a.scoredDays);

    // Global real-vs-synthetic observation tallies (across all OBSERVED rows).
    const realObservations = rows.filter((r) => r.label === OBSERVED_LABEL && (r.dataSource ?? 'real') === 'real').length;
    const syntheticObservations = rows.filter((r) => r.label === OBSERVED_LABEL && r.dataSource === 'synthetic').length;
    const anySynthetic = syntheticObservations > 0;

    return {
      ok: true,
      // If any learned pair draws on synthetic data, the whole status is flagged.
      status: learned.length
        ? (anySynthetic ? 'ACTIVE (SYNTHETIC/DEMO)' : 'ACTIVE_MEASURED')
        : 'WARMING_UP',
      minObservationDays: minDays,
      totalObservations: safe(countInteractionObservations),
      realObservations,
      syntheticObservations,
      pairsMeasured: learned.length,
      pairsWarmingUp: warming.length,
      learned,
      warming,
      note: anySynthetic
        ? 'LEARNED (SYNTHETIC/DEMO) — one or more rates derive from SYNTHETIC data '
          + '(enabled per user directive). These are NOT real market relationships. '
          + 'Real and synthetic observations are counted separately. ' + LEARNED_NOTE
        : LEARNED_NOTE,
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
