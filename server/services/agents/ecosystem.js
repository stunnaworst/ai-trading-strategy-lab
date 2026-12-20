// =============================================================================
//  ecosystem.js — the agent orchestrator.
//
//  Ties the coordination fabric together:
//    - registers the concrete agents,
//    - keeps a small rolling in-memory buffer of this-cycle bus traffic (by
//      subscribing to the bus) so a later agent in a tick can REACT to an earlier
//      agent's message,
//    - exposes runAgentCycle(watchSnapshot) which the watch loop calls once per
//      tick to drive every agent, and
//    - exposes getEcosystemState() for the API/UI (blackboard snapshot + recent
//      durable messages).
//
//  ORDER matters for reactions: Breadth → Macro → NewsGuard → Relationship, so the
//  RelationshipAgent (the main reactor) can hear breadth + macro before it
//  annotates. Each agent is driven through defineAgent's fail-closed run(), so one
//  failing agent never breaks the tick or the others.
//
//  INFORM-ONLY. Agents publish/annotate; nothing here trades or mutates risk.
//  Not financial advice.
// =============================================================================
import { subscribe } from './bus.js';
import { patch as patchBoard, snapshot as boardSnapshot, read as readBoard } from './blackboard.js';
import { loadAgentMessages, countAgentMessages } from '../../store/db.js';
import { breadthAgent } from './breadthAgent.js';
import { macroAgent } from './macroAgent.js';
import { newsGuardAgent } from './newsGuardAgent.js';
import { relationshipAgent } from './relationshipAgent.js';

// Registered agents, in run order (reaction-friendly ordering).
const AGENTS = [breadthAgent, macroAgent, newsGuardAgent, relationshipAgent];

// Rolling buffer of recent bus messages (newest first), kept so a reacting agent
// can "hear" its peers within the same tick. Capped to stay small.
const RECENT_CAP = 200;
let recentBuffer = [];

// Subscribe ONCE at module load: every published message lands here immediately
// (publish() emits synchronously), so by the time a later agent runs in a tick,
// earlier agents' messages are already in the buffer.
subscribe((msg) => {
  recentBuffer.unshift(msg);
  if (recentBuffer.length > RECENT_CAP) recentBuffer.length = RECENT_CAP;
});

let cycles = 0;

/**
 * Drive every agent for one watch-loop tick.
 * Fail-closed: wrapped so it can never throw into the watch loop.
 *
 * @param {object} watchSnapshot - the assembled Live Watch snapshot for this tick
 * @returns {object} a small per-cycle summary (for optional logging)
 */
export function runAgentCycle(watchSnapshot) {
  const summary = { cycle: ++cycles, ran: [], errors: [] };
  try {
    // 1) Seed the blackboard with this tick's raw consolidated view up-front, so
    //    agents reading the board see current session/breadth/macro/news state.
    patchBoard({
      session: watchSnapshot?.session ?? null,
      marketBias: watchSnapshot?.marketBias ?? null,
      breadth: watchSnapshot?.breadth ?? null,
      macroTilt: watchSnapshot?.macro?.riskTilt ?? null,
      newsGuard: watchSnapshot?.newsGuard ?? null,
      flags: watchSnapshot?.macro?.flaggedNqMovers ?? [],
    });

    // 2) Run each agent in order. Each run() is itself fail-closed; we also guard
    //    the call site so a catastrophic failure still can't break the loop.
    for (const agent of AGENTS) {
      try {
        const ctx = { snapshot: watchSnapshot, board: readBoard(), recent: recentBuffer.slice() };
        const res = agent.run(ctx);
        summary.ran.push(agent.id);
        if (res?.error) summary.errors.push({ agent: agent.id, error: res.error });
      } catch (err) {
        summary.errors.push({ agent: agent.id, error: err.message });
      }
    }

    // 3) Stamp the cycle on the board so consumers can see it advanced.
    patchBoard({ lastCycle: summary.cycle, lastCycleAt: new Date().toISOString() });
  } catch (err) {
    summary.errors.push({ agent: 'ecosystem', error: err.message });
  }
  return summary;
}

/**
 * The combined ecosystem state for the API/UI:
 *   - blackboard: the current consolidated world model (detached snapshot),
 *   - recent:     recent durable agent messages (newest first),
 *   - counts:     total messages recorded.
 * All reads are fail-closed → a safe labelled object on any error.
 *
 * @param {object} [opts]
 * @param {number} [opts.since]  - only messages with id > since
 * @param {number} [opts.limit]  - max messages (default 60)
 */
export function getEcosystemState({ since, limit = 60 } = {}) {
  try {
    return {
      ok: true,
      blackboard: boardSnapshot(),
      recent: loadAgentMessages({ since, limit }),
      counts: { totalMessages: safe(countAgentMessages, 0), cycles },
      honesty: 'DEMO / Phase-1 agent ecosystem. All findings are SYNTHETIC/ILLUSTRATIVE '
        + '(no real market feed). INFORM-ONLY — agents never trade or mutate risk. '
        + 'Not financial advice.',
    };
  } catch (err) {
    return {
      ok: false,
      failClosed: true,
      error: err.message,
      blackboard: null,
      recent: [],
      counts: { totalMessages: 0, cycles },
      honesty: 'Ecosystem state unavailable — failed closed. Not financial advice.',
    };
  }
}

/** Just the recent durable messages (fail-closed). */
export function getRecentMessages({ since, limit = 60 } = {}) {
  try {
    return { ok: true, messages: loadAgentMessages({ since, limit }), total: safe(countAgentMessages, 0) };
  } catch (err) {
    return { ok: false, failClosed: true, error: err.message, messages: [], total: 0 };
  }
}

/** Just the blackboard world model (fail-closed). */
export function getBlackboard() {
  try {
    return { ok: true, blackboard: boardSnapshot() };
  } catch (err) {
    return { ok: false, failClosed: true, error: err.message, blackboard: null };
  }
}

function safe(fn, fallback) { try { return fn(); } catch { return fallback; } }
