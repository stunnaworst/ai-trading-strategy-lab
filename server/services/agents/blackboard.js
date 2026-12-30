// =============================================================================
//  blackboard.js — the agent ecosystem's shared world model ("blackboard").
//
//  A single versioned, in-memory object every agent can READ and PATCH. It holds
//  the current consolidated view of the market world the agents agree on:
//    - session phase (from the watch snapshot),
//    - whether NQ and ES agree,
//    - macro tilt,
//    - news-guard state,
//    - notable flags,
//    - per-agent last finding (so agents can react to each other's latest word).
//
//  The classic "blackboard" AI pattern: independent specialists post partial
//  conclusions to one shared surface and build on each other's work, rather than
//  calling each other directly. Here it complements the bus: the BUS is the
//  stream of events (who said what, when); the BLACKBOARD is the latest
//  consolidated state (what the world looks like right now).
//
//  VERSIONING: every patch() bumps an integer `version` and refreshes
//  `updatedAt`, so the UI/consumers can tell when the shared model changed.
//
//  FAIL-CLOSED: read()/patch()/snapshot() never throw. A bad patch is ignored
//  (recorded on the board as the last error) so a single agent can't corrupt or
//  crash the shared state or the watch loop. Not financial advice — INFORM-ONLY.
// =============================================================================

// The shared state. Seeded with a clearly-"warming up" world so any early read
// is honest about having no data yet.
let state = {
  version: 0,
  updatedAt: null,
  session: null,            // { session, subPhase, ... }
  marketBias: null,         // consolidated bias string
  breadth: null,            // { bias, label, dataSource, ... } from internals.js
  macroTilt: null,          // macro.riskTilt (often 'unknown' with no real feed)
  newsGuard: null,          // { tradeAllowed, blockNewEntries, calendarSource, ... }
  flags: [],                // notable flags for this cycle (e.g. NQ-movers)
  agents: {},               // { AgentId: { lastFinding, ts, dataSource, label } }
  lastError: null,          // last patch error (contained), for diagnostics
  honesty: 'Shared notes for the agents. Index direction comes from the price feed when it is '
    + 'connected; macro readings have no feed. Inform-only: agents never trade or change risk. '
    + 'Not financial advice.',
};

/** Read the live shared state object (DO NOT mutate the result; use patch()). */
export function read() {
  return state;
}

/**
 * Merge a partial update into the shared state and bump the version counter.
 * Shallow-merges top-level keys; for the nested `agents` map, merges per-agent
 * entries so one agent's patch never clobbers another's last finding.
 *
 * @param {object} partial
 * @returns {object} the new snapshot (frozen copy)
 */
export function patch(partial) {
  try {
    if (!partial || typeof partial !== 'object') return snapshot();

    // Merge the per-agent map specially so agents don't overwrite each other.
    const nextAgents = { ...state.agents };
    if (partial.agents && typeof partial.agents === 'object') {
      for (const [id, entry] of Object.entries(partial.agents)) {
        nextAgents[id] = { ...(nextAgents[id] || {}), ...entry };
      }
    }

    const { agents: _ignore, ...rest } = partial;
    state = {
      ...state,
      ...rest,
      agents: nextAgents,
      version: state.version + 1,
      updatedAt: new Date().toISOString(),
    };
  } catch (err) {
    // Contain the error on the board; never throw into the caller/watch loop.
    try {
      state = { ...state, lastError: err.message, version: state.version + 1, updatedAt: new Date().toISOString() };
    } catch { /* give up silently — fail closed */ }
  }
  return snapshot();
}

/**
 * Record a single agent's latest finding on the shared board. Convenience
 * wrapper over patch() used by the agent wrappers.
 */
export function noteAgentFinding(agentId, { summary, dataSource, label, detail } = {}) {
  return patch({
    agents: {
      [agentId]: {
        lastFinding: summary ?? null,
        detail: detail ?? null,
        dataSource: dataSource ?? 'na',
        label: label ?? null,
        ts: new Date().toISOString(),
      },
    },
  });
}

/**
 * Return a deep-ish, detached copy of the current state so callers (the API,
 * the UI) can read a stable snapshot without being able to mutate the board.
 */
export function snapshot() {
  try {
    // structuredClone is available on Node 17+. Fall back to JSON if absent.
    return typeof structuredClone === 'function'
      ? structuredClone(state)
      : JSON.parse(JSON.stringify(state));
  } catch {
    // Last resort: return the live object (consumers are read-only by contract).
    return state;
  }
}

/** Reset the board (used by tests). Not wired to any route. */
export function resetBlackboard() {
  state = {
    version: 0, updatedAt: null, session: null, marketBias: null, breadth: null,
    macroTilt: null, newsGuard: null, flags: [], agents: {}, lastError: null,
    honesty: state.honesty,
  };
  return snapshot();
}
