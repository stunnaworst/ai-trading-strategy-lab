// =============================================================================
//  crossInputMonitor.js — MONITORING SCAFFOLD that pairs the relationship graph
//  with the news-source registry to produce a labelled "watchlist": for a focus
//  instrument (default NQ), which RELATED instruments to watch and which NEWS
//  CHANNELS / SOURCES to monitor for each, with a RULE-BASED interactionScore
//  PLACEHOLDER.
//
//  WHAT THIS IS:
//   - The seed of the future cross-input learning engine. It reasons purely over
//     hand-seeded priors (relationshipGraph) + the source catalog
//     (sourceRegistry) + the CURRENT news-guard / calendar state.
//
//  WHAT THIS IS *NOT*:
//   - It does NOT learn, train, fetch news, or score real interactions. The
//     interactionScore is a transparent FORMULA over priors, not observed
//     history. Every output carries:
//        "LEARNING: WARMING UP — based on seeded priors, not observed history".
//
//  REUSE, DON'T REFETCH: callers pass in the newsGuard / calendar state (e.g.
//  the watch-loop snapshot). If omitted, we read the SYNCHRONOUS evaluateNewsGuard()
//  which itself only reads the already-refreshed Forex Factory cache — it never
//  triggers a network fetch here.
//
//  FAIL CLOSED: any internal error returns a safe, clearly-labelled degraded
//  object with an empty watchlist and monitoring:false — never throws, never
//  fabricates data. Not financial advice.
// =============================================================================
import { getDrivers, getPeers, getInstrument, isKnown, getParent } from './relationshipGraph.js';
import { getSource } from './sourceRegistry.js';
import { evaluateNewsGuard } from './newsGuard.js';
import { PRIMARY_FOCUS, ALWAYS_MONITORED } from '../config.js';

/** The honesty note stamped on every watchlist output. */
export const LEARNING_NOTE =
  'LEARNING: WARMING UP — based on seeded priors, not observed history. '
  + 'interactionScore is a rule-based placeholder (credibility × relevance × '
  + 'recency × directionPrior), NOT a measured correlation. Not financial advice.';

// ---------------------------------------------------------------------------
//  Credibility tier → numeric weight (0..1) for the score placeholder.
// ---------------------------------------------------------------------------
const CREDIBILITY_WEIGHT = Object.freeze({
  official: 1.0,
  wire: 0.85,
  established: 0.7,
  company: 0.6,
  low: 0.3,
});

// ---------------------------------------------------------------------------
//  Direction type → directional-conviction weight (0..1). lead-lag is a timing
//  edge only, so it carries less directional conviction than a steady sign.
// ---------------------------------------------------------------------------
const DIRECTION_WEIGHT = Object.freeze({
  positive: 0.8,
  inverse: 0.8,
  'lead-lag': 0.6,
});

// ---------------------------------------------------------------------------
//  Instrument → news channels + source ids to monitor. Keyed first by exact
//  symbol, then by instrument class as a fallback. Source ids reference
//  sourceRegistry.js. This is a hand-seeded mapping (domain knowledge).
// ---------------------------------------------------------------------------
const BY_SYMBOL = {
  USDCAD: { channels: ['dollar', 'energy'], sourceIds: ['forex_factory_calendar', 'fred_api', 'gdelt_doc'] },
  DXY: { channels: ['dollar', 'rates'], sourceIds: ['fred_api', 'fed_rss', 'gdelt_doc'] },
  US10Y: { channels: ['rates'], sourceIds: ['fred_api', 'fed_rss', 'bls_releases', 'bea_releases'] },
  VIX: { channels: ['broad_risk'], sourceIds: ['gdelt_doc', 'finnhub_news'] },
  WTI: { channels: ['energy', 'geopolitics'], sourceIds: ['gdelt_events_tone', 'ofac_recent_actions', 'federal_register_geo'] },
  GOLD: { channels: ['broad_risk', 'dollar'], sourceIds: ['gdelt_doc', 'fred_api'] },
  NVDA: { channels: ['heavyweight', 'chips'], sourceIds: ['finnhub_news', 'sec_edgar', 'bis_commerce', 'marketaux_news'] },
  AAPL: { channels: ['heavyweight'], sourceIds: ['finnhub_news', 'sec_edgar', 'marketaux_news'] },
  MSFT: { channels: ['heavyweight'], sourceIds: ['finnhub_news', 'sec_edgar', 'marketaux_news'] },
  SMH: { channels: ['chips', 'heavyweight'], sourceIds: ['finnhub_news', 'bis_commerce', 'marketaux_news'] },
  XLK: { channels: ['heavyweight'], sourceIds: ['finnhub_news', 'marketaux_news'] },
  XLE: { channels: ['energy'], sourceIds: ['gdelt_events_tone', 'ofac_recent_actions'] },
  QQQ: { channels: ['broad_risk', 'heavyweight'], sourceIds: ['finnhub_news', 'forex_factory_calendar'] },
};
const BY_CLASS = {
  index_future: { channels: ['broad_risk', 'rates'], sourceIds: ['forex_factory_calendar', 'gdelt_doc', 'finnhub_news', 'fed_rss'] },
  fx: { channels: ['dollar'], sourceIds: ['fred_api', 'fed_rss'] },
  rates: { channels: ['rates'], sourceIds: ['fred_api', 'fed_rss', 'bls_releases'] },
  volatility: { channels: ['broad_risk'], sourceIds: ['gdelt_doc'] },
  commodity: { channels: ['energy'], sourceIds: ['gdelt_events_tone'] },
  sector_etf: { channels: ['heavyweight'], sourceIds: ['finnhub_news', 'marketaux_news'] },
  mega_cap: { channels: ['heavyweight'], sourceIds: ['finnhub_news', 'sec_edgar'] },
};

/** Resolve the channels + sources to monitor for one instrument symbol. */
function channelsFor(symbol) {
  if (BY_SYMBOL[symbol]) return BY_SYMBOL[symbol];
  const node = getInstrument(symbol);
  if (node && BY_CLASS[node.class]) return BY_CLASS[node.class];
  return { channels: [], sourceIds: [] };
}

/** Expand source ids into {id, name, credibilityTier, honestyLabel} rows. */
function resolveSources(sourceIds) {
  return sourceIds
    .map((id) => getSource(id))
    .filter(Boolean)
    .map((s) => ({
      id: s.id,
      name: s.name,
      credibilityTier: s.credibilityTier,
      honestyLabel: s.honestyLabel, // REAL / ADAPTER_PENDING / ILLUSTRATIVE
      auth: s.auth,
    }));
}

/** Best (highest) credibility weight among a set of sources (0..1). */
function bestCredibility(sources) {
  if (!sources.length) return 0.3; // unknown → low
  return Math.max(...sources.map((s) => CREDIBILITY_WEIGHT[s.credibilityTier] ?? 0.3));
}

/**
 * Rule-based interactionScore PLACEHOLDER (0..1). Deliberately a transparent
 * product of four priors, each clamped to 0..1:
 *   - credibility : best credibility weight among mapped sources
 *   - relevance   : the edge's strengthPrior (how strongly it moves the focus)
 *   - recency     : WARMING-UP placeholder — no observed news yet, so a neutral
 *                   baseline, nudged UP when a news-guard window is active now
 *                   (high-impact news is imminent/live → anything we watch is
 *                   "fresher"). This is the hook the future engine replaces with
 *                   real article recency.
 *   - directionPrior : directional-conviction weight by edge direction type.
 * Returns the factors too, so the UI can show the math honestly.
 */
function scoreInteraction({ strengthPrior, direction, sources, newsGuard }) {
  const credibility = bestCredibility(sources);
  const relevance = clamp01(strengthPrior);
  // Recency placeholder: 0.5 baseline; 0.75 if a no-trade window is active now.
  const windowActive = !!(newsGuard && newsGuard.inWindow);
  const recency = windowActive ? 0.75 : 0.5;
  const directionPrior = DIRECTION_WEIGHT[direction] ?? 0.5;
  const score = credibility * relevance * recency * directionPrior;
  return {
    interactionScore: round2(score),
    factors: {
      credibility: round2(credibility),
      relevance: round2(relevance),
      recency: round2(recency),
      directionPrior: round2(directionPrior),
      recencyBasis: windowActive
        ? 'news-guard window ACTIVE now (placeholder bump)'
        : 'no active window (neutral placeholder)',
    },
  };
}

/**
 * buildCrossInputWatchlist — the main scaffold entry point.
 *
 * @param {Object}  [opts]
 * @param {string}  [opts.focus='NQ']   focus instrument symbol
 * @param {Object}  [opts.newsGuard]    reuse an existing news-guard result
 *                                      (e.g. from the watch snapshot); if absent
 *                                      we read evaluateNewsGuard() (cache-only).
 * @param {Object}  [opts.calendarState] optional {calendarSource, calendarIsReal,
 *                                      calendarAvailable} if the caller already
 *                                      has it; otherwise derived from newsGuard.
 * @returns a labelled watchlist object. FAILS CLOSED on any error.
 */
export function buildCrossInputWatchlist({ focus = PRIMARY_FOCUS, newsGuard, calendarState } = {}) {
  const generatedAt = new Date().toISOString();
  try {
    const focusSym = String(focus || PRIMARY_FOCUS).trim().toUpperCase();

    // --- Fail closed: unknown focus instrument -> empty, labelled result -----
    if (!isKnown(focusSym)) {
      return degraded(generatedAt, focusSym,
        `Unknown focus instrument "${focusSym}" — not in the relationship graph.`);
    }

    // --- Reuse the news-guard state; do NOT refetch. ------------------------
    //     evaluateNewsGuard() is synchronous and reads only the warm FF cache.
    let ng = newsGuard;
    if (!ng) {
      try { ng = evaluateNewsGuard(); } catch { ng = null; }
    }
    // Fail closed: if we still have no news-guard read, assume protective.
    const newsGuardOk = !!ng;
    const cal = calendarState || (ng ? {
      calendarSource: ng.calendarSource,
      calendarIsReal: ng.calendarIsReal,
      calendarAvailable: ng.calendarAvailable,
    } : { calendarSource: 'UNKNOWN', calendarIsReal: false, calendarAvailable: false });

    // --- Assemble the related universe: drivers (things that move focus) +
    //     peers (siblings). Drivers first (they matter most to "what moves X").
    let drivers = getDrivers(focusSym);
    // Micros (e.g. MNQ) have no direct driver edges — they share their full-size
    // parent's drivers (same underlying index). Inherit the parent's drivers so a
    // micro focus is monitored with the same intermarket set as its parent.
    const parentSym = getParent(focusSym);
    if (parentSym) {
      const inherited = getDrivers(parentSym).map((d) => ({
        ...d,
        rationale: `${d.rationale} (inherited: ${focusSym} tracks full-size ${parentSym}).`,
      }));
      const have = new Set(drivers.map((d) => d.driver));
      drivers = [...drivers, ...inherited.filter((d) => !have.has(d.driver))];
    }
    const peers = getPeers(focusSym);

    // Merge into a single watchlist keyed by symbol (keep the strongest edge).
    const byWatch = new Map();
    for (const d of drivers) {
      addWatch(byWatch, d.driver, {
        role: 'driver',
        direction: d.direction,
        strengthPrior: d.strengthPrior,
        relation: d.relation,
        rationale: d.rationale,
        label: d.label,
      }, ng);
    }
    for (const p of peers) {
      addWatch(byWatch, p.symbol, {
        role: 'peer',
        direction: p.direction || 'positive',
        strengthPrior: p.strengthPrior ?? 0.5,
        relation: p.via === 'edge' ? 'peer' : 'peer-class',
        rationale: p.via === 'edge' ? 'Explicit peer edge.' : 'Same instrument class.',
        label: 'ILLUSTRATIVE_PRIOR',
      }, ng);
    }

    // Always-monitored co-instruments (per config.ALWAYS_MONITORED, e.g. NQ/ES/MES):
    // these are the fixed supporting symbols we keep alongside the primary focus to
    // make the best trade decision, so guarantee they are on the watchlist even if
    // the graph didn't already surface them as a driver/peer. (Skip the focus itself.)
    for (const sym of ALWAYS_MONITORED) {
      const s = String(sym).trim().toUpperCase();
      if (!s || s === focusSym || !isKnown(s) || byWatch.has(s)) continue;
      addWatch(byWatch, s, {
        role: 'peer',
        direction: 'positive',
        strengthPrior: 0.5,
        relation: 'always-monitored',
        rationale: 'Fixed supporting co-instrument (config.ALWAYS_MONITORED) — kept '
          + 'on the watchlist alongside the primary focus for cross-checking decisions.',
        label: 'ILLUSTRATIVE_PRIOR',
      }, ng);
    }

    const watchlist = [...byWatch.values()].sort(
      (a, b) => b.interactionScore - a.interactionScore,
    );

    return {
      ok: true,
      monitoring: true,
      focus: focusSym,
      focusMeta: getInstrument(focusSym),
      generatedAt,
      newsGuard: ng ? {
        tradeAllowed: ng.tradeAllowed,
        blockNewEntries: ng.blockNewEntries,
        inWindow: ng.inWindow,
        reason: ng.reason,
      } : null,
      newsGuardOk,
      calendar: cal,
      watchlist,
      counts: { drivers: drivers.length, peers: peers.length, watched: watchlist.length },
      honesty: {
        learning: LEARNING_NOTE,
        edges: 'ILLUSTRATIVE_PRIOR',
        disclaimer: 'Not financial advice. Foundation/seed layer — no observed history yet.',
      },
    };
  } catch (err) {
    // FAIL CLOSED: never throw, never fabricate.
    return degraded(generatedAt, String(focus || 'NQ').toUpperCase(),
      `Internal error building watchlist — failing closed. (${err && err.message})`);
  }
}

/** Add/merge one watched instrument with its channels, sources and score. */
function addWatch(map, symbol, edge, newsGuard) {
  const { channels, sourceIds } = channelsFor(symbol);
  const sources = resolveSources(sourceIds);
  const { interactionScore, factors } = scoreInteraction({
    strengthPrior: edge.strengthPrior,
    direction: edge.direction,
    sources,
    newsGuard,
  });
  const existing = map.get(symbol);
  // Keep the entry with the higher score (strongest edge wins) but remember both roles.
  if (existing && existing.interactionScore >= interactionScore) {
    if (!existing.roles.includes(edge.role)) existing.roles.push(edge.role);
    return;
  }
  const node = getInstrument(symbol);
  map.set(symbol, {
    symbol,
    name: node ? node.name : symbol,
    class: node ? node.class : null,
    roles: existing ? Array.from(new Set([...existing.roles, edge.role])) : [edge.role],
    direction: edge.direction,
    strengthPrior: edge.strengthPrior,
    relation: edge.relation,
    rationale: edge.rationale,
    label: edge.label, // ILLUSTRATIVE_PRIOR
    channels,
    sources,
    interactionScore,
    scoreFactors: factors,
  });
}

/** A safe, clearly-labelled degraded result (fail-closed). */
function degraded(generatedAt, focus, reason) {
  return {
    ok: false,
    monitoring: false,
    failClosed: true,
    focus,
    generatedAt,
    newsGuard: null,
    newsGuardOk: false,
    watchlist: [],
    counts: { drivers: 0, peers: 0, watched: 0 },
    reason,
    honesty: {
      learning: LEARNING_NOTE,
      disclaimer: 'Not financial advice. Failed closed — no watchlist produced.',
    },
  };
}

// ---- tiny helpers ----------------------------------------------------------
function clamp01(n) { return Math.max(0, Math.min(1, Number(n) || 0)); }
function round2(n) { return Math.round((Number(n) || 0) * 100) / 100; }
