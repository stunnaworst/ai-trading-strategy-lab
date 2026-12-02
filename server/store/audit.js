// =============================================================================
//  audit.js — Append-only, timestamped audit trail (now durable in SQLite).
//
//  Every meaningful event (data pull, signal, vote, order, approval, kill) is
//  appended to the audit_log table. Entries are NEVER mutated or removed:
//  this module only ever INSERTs and SELECTs — there is no UPDATE/DELETE path
//  to audit_log anywhere in the codebase. The log therefore survives restarts
//  and forms the tamper-evident history Phase 3 will build on.
//
//  Public API is unchanged (audit / getAudit / clearAudit) so routes and
//  services need no changes.
// =============================================================================
import { insertAudit, selectAudit } from './db.js';

/**
 * Append an immutable audit entry (persisted to SQLite).
 * @param {string} type    category, e.g. 'data', 'signal', 'vote', 'order', 'approval', 'risk', 'kill'
 * @param {string} message human-readable summary
 * @param {object} [meta]  structured details (stored as JSON)
 * @param {string} [actor] who/what caused it (e.g. 'system', 'user', agent id)
 * @returns {{id:number, ts:string, type:string, actor:string, message:string, meta:object}}
 */
export function audit(type, message, meta = {}, actor = 'system') {
  const ts = new Date().toISOString();
  const id = insertAudit({ ts, type, actor, message, meta });
  return { id, ts, type, actor, message, meta };
}

/** Return the audit log (chronological). Pass newestFirst=true to reverse. */
export function getAudit(newestFirst = false) {
  return selectAudit(newestFirst);
}

/**
 * APPEND-ONLY: the audit log is intentionally immutable. Clearing it would
 * require a DELETE against audit_log, which is forbidden by design, so this is
 * a deliberate no-op kept only for backwards-compatible imports.
 */
export function clearAudit() {
  console.warn('[audit] clearAudit() ignored — the audit log is append-only and cannot be cleared.');
  return { ok: false, reason: 'append-only' };
}
