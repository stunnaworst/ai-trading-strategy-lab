// =============================================================================
//  bus.js — the agent ecosystem's in-process message bus (pub/sub).
//
//  WHAT IT IS: a tiny EventEmitter-backed publish/subscribe channel that lets
//  the lab's services talk to each other as "agents" instead of only through
//  shared SQLite + the audit log. An agent calls publish(msg) to broadcast a
//  labelled finding/alert/reaction/status; any number of subscribers receive it
//  synchronously via subscribe(handler).
//
//  DURABILITY: every published message is ALSO persisted via insertAgentMessage
//  so there is a durable, append-only "who-said-what" trail (the agent_messages
//  table) independent of in-memory listeners. publish() stamps `ts` centrally so
//  callers never have to.
//
//  FAIL-CLOSED (critical — this runs inside the watch loop):
//    - A throwing subscriber handler is caught and swallowed (logged to the
//      durable trail as a bus error) so one bad listener can NEVER crash the bus,
//      the publishing agent, or the watch loop.
//    - A persistence failure is likewise caught: the in-memory broadcast still
//      happens, so a transient DB hiccup never drops live coordination.
//
//  SCOPE: Phase-1 INFORM-ONLY. Messages inform peers + the human; nothing on the
//  bus executes trades or mutates risk/positions. Not financial advice.
// =============================================================================
import { EventEmitter } from 'node:events';
import { insertAgentMessage } from '../../store/db.js';

const CHANNEL = 'agent-message';

// A single shared emitter for the whole process. We raise the listener cap a
// little above the default 10 because several agents subscribe at startup.
const emitter = new EventEmitter();
emitter.setMaxListeners(50);

// Valid message types (kept permissive — unknown types still flow, but we
// normalise to a known set for the UI / filters).
const KNOWN_TYPES = new Set(['finding', 'alert', 'reaction', 'status']);

// Valid honesty data-source tags. Everything in Phase 1 is synthetic/illustrative
// or not-applicable; 'real' exists so the shape is ready for the future feed.
const KNOWN_SOURCES = new Set(['synthetic', 'real', 'illustrative', 'na']);

/**
 * Publish a message onto the bus.
 *
 * @param {object} msg
 * @param {string} msg.fromAgent   - publishing agent id (e.g. 'BreadthAgent')
 * @param {string} msg.type        - finding | alert | reaction | status
 * @param {string} [msg.topic]     - short subject key (e.g. 'breadth')
 * @param {object} [msg.payload]   - JSON-serialisable structured details
 * @param {string} [msg.dataSource]- synthetic | real | illustrative | na
 * @param {string} [msg.label]     - human-readable honesty label
 * @returns {object} the stamped message that was broadcast (with ts + id when persisted)
 */
export function publish(msg = {}) {
  // Build a normalised, ts-stamped copy. Never mutate the caller's object.
  const stamped = {
    ts: new Date().toISOString(),
    fromAgent: String(msg.fromAgent || 'unknown'),
    type: KNOWN_TYPES.has(msg.type) ? msg.type : 'status',
    topic: msg.topic != null ? String(msg.topic) : null,
    payload: msg.payload ?? null,
    dataSource: KNOWN_SOURCES.has(msg.dataSource) ? msg.dataSource : 'na',
    label: msg.label != null ? String(msg.label) : null,
  };

  // 1) Persist first (durable trail). A DB failure must not stop the broadcast.
  try {
    stamped.id = insertAgentMessage(stamped);
  } catch (err) {
    // Swallow — the live broadcast below still informs subscribers.
    stamped.persistError = err.message;
  }

  // 2) Broadcast to in-memory subscribers. EventEmitter calls listeners
  //    synchronously; we wrap the emit so a throwing handler cannot escape.
  try {
    emitter.emit(CHANNEL, stamped);
  } catch (err) {
    // A listener threw and EventEmitter re-raised it — record, never propagate.
    safeRecordBusError('emit', err);
  }

  return stamped;
}

/**
 * Subscribe to every message on the bus. Returns an unsubscribe function.
 * The handler is wrapped so that if IT throws, the error is contained and
 * recorded — it can never crash the bus or the publishing agent.
 *
 * @param {(msg: object) => void} handler
 * @returns {() => void} unsubscribe
 */
export function subscribe(handler) {
  if (typeof handler !== 'function') return () => {};
  const wrapped = (msg) => {
    try {
      handler(msg);
    } catch (err) {
      safeRecordBusError('subscriber', err);
    }
  };
  emitter.on(CHANNEL, wrapped);
  return () => emitter.off(CHANNEL, wrapped);
}

/** Current number of live subscribers (handy for diagnostics/tests). */
export function subscriberCount() {
  return emitter.listenerCount(CHANNEL);
}

// Record a bus-level error to the durable trail WITHOUT going back through
// publish() (avoids any chance of a recursive failure loop).
function safeRecordBusError(where, err) {
  try {
    insertAgentMessage({
      ts: new Date().toISOString(),
      fromAgent: 'bus',
      type: 'status',
      topic: 'bus-error',
      payload: { where, error: err?.message || String(err) },
      dataSource: 'na',
      label: 'BUS ERROR (contained — fail-closed)',
    });
  } catch {
    /* last-resort: nothing else we can safely do; never throw out of the bus */
  }
}
