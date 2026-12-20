// =============================================================================
//  relationshipGraph.js — FOUNDATION query layer over the hand-seeded,
//  ILLUSTRATIVE instrument-relationship priors (relationshipGraphSeed.js).
//
//  PURPOSE: let the (future) learning engine ask simple questions like
//     "what moves NQ, and what should I watch alongside it?"
//  without re-reading the raw seed array. It is PURE + SYNCHRONOUS + read-only.
//
//  ⚠️ HONESTY: every edge returned carries label:'ILLUSTRATIVE_PRIOR'. These are
//     domain-knowledge beliefs, NOT measured correlations. The future engine may
//     append observed records that override these. Not financial advice.
//
//  The graph is treated as UNDIRECTED for "related" questions (if A affects B,
//  then B is related to A), but the stored direction/relation are preserved so
//  callers can distinguish drivers (things that move X) from peers (siblings).
// =============================================================================
import { INSTRUMENTS, EDGES, EDGE_LABEL } from './relationshipGraphSeed.js';

// ---------------------------------------------------------------------------
//  Build fast lookup indexes once at module load.
// ---------------------------------------------------------------------------
const bySymbol = new Map(INSTRUMENTS.map((i) => [i.symbol, i]));

// Normalize + stamp the honesty label on every edge exactly once.
const EDGE_LIST = EDGES.map((e) => ({
  from: e.from,
  to: e.to,
  direction: e.direction,
  strengthPrior: e.strengthPrior,
  relation: e.relation,
  rationale: e.rationale,
  label: EDGE_LABEL, // ALWAYS 'ILLUSTRATIVE_PRIOR'
}));

/** Return a normalized copy of an edge, optionally flipped to read from `anchor`. */
function orient(edge, anchor) {
  if (edge.from === anchor) {
    return { ...edge, other: edge.to, role: 'affects' }; // anchor affects `other`
  }
  // anchor is the target: `other` is a DRIVER of the anchor.
  return { ...edge, other: edge.from, role: 'driven-by' };
}

/** True if a symbol exists in the instrument catalog. */
export function isKnown(symbol) {
  return bySymbol.has(normalize(symbol));
}

/** Normalize a symbol (upper-case, trimmed). Unknown input stays as-is. */
function normalize(symbol) {
  return String(symbol || '').trim().toUpperCase();
}

/** The instrument node metadata, or null. */
export function getInstrument(symbol) {
  return bySymbol.get(normalize(symbol)) || null;
}

/**
 * The full-size parent of a micro contract (e.g. getParent('MES') === 'ES'), or
 * null for a non-micro / unknown symbol. Micros share their parent's drivers.
 */
export function getParent(symbol) {
  const node = bySymbol.get(normalize(symbol));
  return node && node.parent ? node.parent : null;
}

/** All instrument nodes (copy). */
export function listInstruments() {
  return INSTRUMENTS.map((i) => ({ ...i }));
}

/**
 * getRelated(instrument) — EVERY edge touching the instrument (as `from` OR
 * `to`), oriented so each result reads from the anchor's point of view.
 * Returns [] for an unknown symbol (fail soft — never throws).
 *
 * Each result: { other, direction, strengthPrior, relation, role, rationale,
 *                label, from, to } sorted by strengthPrior desc.
 */
export function getRelated(instrument) {
  const sym = normalize(instrument);
  if (!bySymbol.has(sym)) return [];
  return EDGE_LIST
    .filter((e) => e.from === sym || e.to === sym)
    .map((e) => orient(e, sym))
    .sort((a, b) => b.strengthPrior - a.strengthPrior);
}

/**
 * getPeers(instrument) — instruments in the SAME class (e.g. NQ's peers are the
 * other index futures), plus any edge with relation === 'peer'. Returns an array
 * of { symbol, name, class, via } where `via` is 'class' or an edge.
 */
export function getPeers(instrument) {
  const sym = normalize(instrument);
  const node = bySymbol.get(sym);
  if (!node) return [];
  const peers = new Map();
  // 1) Same-class siblings.
  for (const i of INSTRUMENTS) {
    if (i.symbol !== sym && i.class === node.class) {
      peers.set(i.symbol, { symbol: i.symbol, name: i.name, class: i.class, via: 'class' });
    }
  }
  // 2) Explicit relation:'peer' edges (may cross classes, e.g. QQQ↔NQ).
  for (const e of getRelated(sym)) {
    if (e.relation === 'peer' && !peers.has(e.other)) {
      const o = bySymbol.get(e.other);
      peers.set(e.other, {
        symbol: e.other, name: o ? o.name : e.other, class: o ? o.class : null,
        via: 'edge', direction: e.direction, strengthPrior: e.strengthPrior,
      });
    }
  }
  return [...peers.values()];
}

/**
 * getDrivers(instrument) — the things that MOVE the instrument: edges where the
 * instrument is the target (`to`), i.e. role 'driven-by'. This answers
 * "what should I watch that pushes NQ around". Includes constituents,
 * intermarket and sector drivers plus lead-lag timing edges.
 *
 * Each result: { driver, direction, strengthPrior, relation, rationale, label }
 * sorted by strengthPrior desc.
 */
export function getDrivers(instrument) {
  const sym = normalize(instrument);
  if (!bySymbol.has(sym)) return [];
  return EDGE_LIST
    .filter((e) => e.to === sym)
    .map((e) => ({
      driver: e.from,
      direction: e.direction,
      strengthPrior: e.strengthPrior,
      relation: e.relation,
      rationale: e.rationale,
      label: e.label,
    }))
    .sort((a, b) => b.strengthPrior - a.strengthPrior);
}

/** All edges (normalized copies with the honesty label). For persistence/seed. */
export function allEdges() {
  return EDGE_LIST.map((e) => ({ ...e }));
}

/** Small summary for status/knowledge views. */
export function graphSummary() {
  const byDirection = EDGE_LIST.reduce((a, e) => {
    a[e.direction] = (a[e.direction] || 0) + 1; return a;
  }, {});
  return {
    instruments: INSTRUMENTS.length,
    edges: EDGE_LIST.length,
    byDirection,
    label: EDGE_LABEL,
    note:
      'ILLUSTRATIVE priors only — hand-seeded domain knowledge, NOT measured '
      + 'correlations. The future learning engine appends observed records. '
      + 'Not financial advice.',
  };
}
