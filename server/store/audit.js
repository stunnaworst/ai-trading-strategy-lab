// =============================================================================
//  audit.js — Append-only, timestamped audit trail.
//  Every meaningful event (data pull, signal, vote, order, approval, kill)
//  is appended here. Entries are never mutated or removed (append-only).
// =============================================================================

/** @type {Array<{id:number, ts:string, type:string, actor:string, message:string, meta:object}>} */
const entries = [];
let seq = 1;

/**
 * Append an immutable audit entry.
 * @param {string} type   category, e.g. 'data', 'signal', 'vote', 'order', 'approval', 'risk', 'kill'
 * @param {string} message human-readable summary
 * @param {object} [meta]  structured details
 * @param {string} [actor] who/what caused it (e.g. 'system', 'user', agent id)
 */
export function audit(type, message, meta = {}, actor = 'system') {
  const entry = {
    id: seq++,
    ts: new Date().toISOString(),
    type,
    actor,
    message,
    meta,
  };
  entries.push(entry);
  return entry;
}

/** Return the audit log (chronological). Pass newestFirst=true to reverse. */
export function getAudit(newestFirst = false) {
  return newestFirst ? [...entries].reverse() : [...entries];
}

export function clearAudit() {
  entries.length = 0;
  seq = 1;
}
