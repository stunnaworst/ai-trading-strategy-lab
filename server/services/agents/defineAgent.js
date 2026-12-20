// =============================================================================
//  defineAgent.js — tiny helper for declaring an "agent" over an existing service.
//
//  An agent in this ecosystem is deliberately thin: it does NOT own data or
//  business logic. It WRAPS an existing lab service (internals, macro, newsGuard,
//  relationship/learning) and, once per watch-loop tick:
//    1. reads its inputs from the shared watch snapshot / its service,
//    2. publishes a LABELLED finding to the bus (durably persisted),
//    3. patches the blackboard with its conclusion,
//    4. optionally REACTS to peers' recent messages (inform-only annotation).
//
//  This helper standardises that lifecycle + the fail-closed guarantees so each
//  concrete agent file stays small and readable. A thrown error inside an agent's
//  observe()/react() is caught here and turned into a labelled 'status' error
//  message — one failing agent can NEVER break the tick or the other agents.
//
//  INFORM-ONLY: agents publish and annotate; they never execute trades or mutate
//  risk/positions. Not financial advice.
// =============================================================================
import { publish } from './bus.js';
import { noteAgentFinding, read as readBoard } from './blackboard.js';

/**
 * Define an agent.
 *
 * @param {object} spec
 * @param {string} spec.id                      - unique agent id (e.g. 'BreadthAgent')
 * @param {string} spec.topic                   - default topic for its messages
 * @param {(ctx) => (object|null)} spec.observe - produce this tick's finding.
 *        Receives { snapshot, board, recent } and returns a finding object:
 *          { summary, payload, dataSource, label, type?, alert? } or null to skip.
 * @param {(ctx, finding) => (object[]|object|null)} [spec.react] - optional.
 *        Produce zero or more 'reaction' messages based on peers' recent
 *        messages. Receives the same ctx plus this tick's own finding. Each
 *        reaction: { summary, payload, dataSource, label, topic? }.
 * @returns {{ id, topic, run(ctx): object }}
 */
export function defineAgent(spec) {
  const { id, topic, observe, react } = spec;

  function run(ctx) {
    const result = { id, published: [], error: null };

    // ---- 1 + 2 + 3: observe → publish finding → patch blackboard ----------
    let finding = null;
    try {
      finding = typeof observe === 'function' ? observe(ctx) : null;
    } catch (err) {
      finding = null;
      result.error = err.message;
      // Publish a contained error as a status message so the trail shows the gap.
      safePublish({
        fromAgent: id, type: 'status', topic: `${topic}:error`,
        payload: { error: err.message },
        dataSource: 'na', label: `${id} failed this tick (contained — fail-closed)`,
      }, result);
    }

    if (finding) {
      const msg = safePublish({
        fromAgent: id,
        type: finding.alert ? 'alert' : (finding.type || 'finding'),
        topic: finding.topic || topic,
        payload: finding.payload ?? null,
        dataSource: finding.dataSource || 'na',
        label: finding.label || null,
      }, result);

      // Record the agent's latest word on the shared board.
      try {
        noteAgentFinding(id, {
          summary: finding.summary ?? null,
          detail: finding.payload ?? null,
          dataSource: finding.dataSource || 'na',
          label: finding.label || null,
        });
      } catch { /* blackboard is fail-closed; ignore */ }

      // ---- 4: optional inform-only reactions to peers ---------------------
      if (typeof react === 'function') {
        try {
          const reactions = react(ctx, finding) || [];
          for (const r of [].concat(reactions)) {
            if (!r) continue;
            safePublish({
              fromAgent: id,
              type: 'reaction',
              topic: r.topic || `${topic}:reaction`,
              payload: r.payload ?? null,
              dataSource: r.dataSource || 'na',
              label: r.label || null,
            }, result);
          }
        } catch (err) {
          // Reactions are best-effort; a failure here never affects the finding.
          result.reactError = err.message;
        }
      }

      result.finding = { summary: finding.summary, dataSource: finding.dataSource, label: finding.label };
    }

    return result;
  }

  return { id, topic, run };
}

// Publish without ever throwing; record what was published on the agent result.
function safePublish(msg, result) {
  try {
    const stamped = publish(msg);
    result.published.push({ type: stamped.type, topic: stamped.topic, id: stamped.id });
    return stamped;
  } catch (err) {
    result.error = result.error || err.message;
    return msg;
  }
}

/**
 * Small convenience for agents: find the most recent message on a topic (or from
 * an agent) within the recent-messages slice handed to this tick. Used by
 * reacting agents to "hear" their peers. Pure + null-safe.
 */
export function findRecent(recent, { topic, fromAgent, type } = {}) {
  if (!Array.isArray(recent)) return null;
  return recent.find((m) =>
    (topic == null || m.topic === topic)
    && (fromAgent == null || m.fromAgent === fromAgent)
    && (type == null || m.type === type)) || null;
}

// Re-export board reader for agents that want the whole consolidated view.
export { readBoard };
