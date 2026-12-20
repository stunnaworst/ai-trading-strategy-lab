// =============================================================================
//  agentEcosystem.js (frontend) — the live "Agent ecosystem" panel.
//
//  Polls GET /api/agents/state (the coordination fabric) and paints two things:
//
//   1. The BLACKBOARD — the shared world model every agent reads/updates:
//      session, overall market bias, breadth, macro tilt, news-guard state, and
//      each agent's most recent finding.
//
//   2. The MESSAGE FEED — a scrolling, newest-first log of what each agent just
//      published to the bus (findings + inform-only reactions to peers), each
//      row carrying its own honesty label and a REAL / SYNTHETIC / ILLUSTRATIVE
//      source pill.
//
//  Everything here is DEMO / Phase-1 and INFORM-ONLY: agents talk to each other
//  and to you, but never trade or mutate risk. Synthetic-derived learning is
//  clearly tagged so it is never read as a real market relationship.
//  Not financial advice.
// =============================================================================
import { api, $, el, fmtTime } from './api.js';

// A REAL / SYNTHETIC / ILLUSTRATIVE pill for a message's data_source.
function sourcePill(source) {
  const s = String(source || '').toLowerCase();
  if (s === 'real' || s === 'real-proxy') return el('span', { class: 'tag tag-real' }, 'REAL');
  if (s === 'illustrative') return el('span', { class: 'tag tag-synthetic' }, 'ILLUSTRATIVE');
  if (s === 'na' || s === '') return el('span', { class: 'tag tag-demo' }, 'DEMO');
  return el('span', { class: 'tag tag-synthetic' }, 'SYNTHETIC');
}

// Bias → colour class (shared vocabulary with the Live Watch panel).
function biasClass(b) {
  return b === 'bullish' ? 'bias-up' : b === 'bearish' ? 'bias-down' : 'bias-flat';
}

// Short, readable one-liner for a message type.
function typeBadge(type) {
  const t = String(type || '').toLowerCase();
  const cls = t === 'reaction' ? 'ae-type-reaction'
    : t === 'alert' ? 'ae-type-alert'
      : t === 'status' ? 'ae-type-status' : 'ae-type-finding';
  return el('span', { class: `ae-type ${cls}` }, t || 'finding');
}

function render(state) {
  const root = $('#agent-ecosystem');
  if (!root) return;

  // Fail-closed / warming-up guards.
  if (!state || state.ok === false || !state.blackboard) {
    root.innerHTML =
      '<p class="empty">Ecosystem warming up… the first agent messages appear within a few seconds.</p>';
    return;
  }
  root.innerHTML = '';

  const bb = state.blackboard;
  const counts = state.counts || {};

  // ---- Top chips: blackboard version + cycles + market bias -----------------
  root.append(el('div', { class: 'watch-top' }, [
    el('div', { class: 'watch-chip' }, [
      el('span', { class: 'watch-k' }, 'World model'),
      el('span', { class: 'watch-v' }, `v${bb.version ?? '—'}`),
    ]),
    el('div', { class: 'watch-chip' }, [
      el('span', { class: 'watch-k' }, 'Market bias'),
      el('span', { class: `watch-v ${biasClass(bb.marketBias)}` }, (bb.marketBias || '—').toUpperCase()),
    ]),
    el('div', { class: 'watch-chip' }, [
      el('span', { class: 'watch-k' }, 'Session'),
      el('span', { class: 'watch-v' }, bb.session?.session || '—'),
    ]),
    el('div', { class: 'watch-chip' }, [
      el('span', { class: 'watch-k' }, 'Activity'),
      el('span', { class: 'watch-v' }, `${counts.cycles ?? 0} cycles · ${counts.totalMessages ?? 0} msgs`),
    ]),
  ]));

  // ---- Per-agent latest finding (the "who's saying what" board) -------------
  const agents = bb.agents || {};
  const agentNames = Object.keys(agents);
  const board = el('div', { class: 'watch-block' }, [
    el('div', { class: 'section-label' }, `Agents on the blackboard (${agentNames.length})`),
  ]);
  if (agentNames.length) {
    const rows = agentNames.map((name) => {
      const a = agents[name] || {};
      return el('div', { class: 'ae-agent-row' }, [
        el('span', { class: 'ae-agent-name' }, name),
        el('span', { class: 'ae-agent-finding' }, a.lastFinding || '—'),
        sourcePill(a.dataSource),
      ]);
    });
    board.append(el('div', { class: 'ae-agent-rows' }, rows));
  } else {
    board.append(el('p', { class: 'hint' }, 'No agent has posted yet — warming up.'));
  }
  root.append(board);

  // ---- Message feed (newest first) -----------------------------------------
  const recent = state.recent || [];
  const feed = el('div', { class: 'watch-block' }, [
    el('div', { class: 'section-label' }, '📨 Inter-agent message feed (newest first)'),
  ]);
  if (recent.length) {
    const items = recent.map((m) => el('div', { class: 'ae-msg' }, [
      el('div', { class: 'ae-msg-head' }, [
        el('span', { class: 'ae-msg-from' }, m.fromAgent || '—'),
        typeBadge(m.type),
        el('span', { class: 'ae-msg-topic' }, m.topic || ''),
        el('span', { class: 'ae-msg-time' }, m.ts ? fmtTime(m.ts) : ''),
        sourcePill(m.dataSource),
      ]),
      el('div', { class: 'ae-msg-label' }, m.label || ''),
      m.payload ? el('div', { class: 'ae-msg-payload' }, summarizePayload(m.payload)) : null,
    ]));
    feed.append(el('div', { class: 'ae-feed' }, items));
  } else {
    feed.append(el('p', { class: 'hint' }, 'No messages on the bus yet.'));
  }
  root.append(feed);

  // ---- Honesty footer ------------------------------------------------------
  if (state.honesty) root.append(el('p', { class: 'hint ae-honesty' }, state.honesty));
}

// Compact, human-readable one-line summary of a message payload (no raw JSON dump).
function summarizePayload(payload) {
  try {
    if (payload == null) return '';
    if (typeof payload === 'string') return payload;
    const parts = [];
    for (const [k, v] of Object.entries(payload)) {
      if (v == null || v === '' || (Array.isArray(v) && v.length === 0)) continue;
      if (typeof v === 'object') continue; // keep the line short; nested shown in Live Watch
      parts.push(`${k}: ${v}`);
    }
    return parts.slice(0, 6).join(' · ');
  } catch {
    return '';
  }
}

async function refresh() {
  try { render(await api.agentsState()); } catch { /* transient — keep last paint */ }
}

/** Start the Agent ecosystem panel (immediate paint, then poll ~15s). */
export function startAgentEcosystemPanel() {
  refresh();
  setInterval(refresh, 15_000);
}
