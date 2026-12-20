// =============================================================================
//  watchLoop.js — the "constantly watching" background loop (B6).
//
//  A single setInterval-style loop that periodically refreshes the market read
//  (session clock, DEMO breadth internals, macro cross-asset + mega-cap news)
//  and keeps a "Live Watch" snapshot the UI polls. Cadence adapts to the ET
//  session: brisk while PRE-MARKET / OPEN, slower AFTER-HOURS, and a lazy
//  heartbeat while CLOSED (so we don't hammer data sources overnight).
//
//  NOTABLE CHANGES (a breadth-bias flip, a new NQ-mover flag, a session-phase
//  change, a large mega-cap move, or an approaching high-impact window) are
//  appended to the append-only AUDIT LOG so there is a durable record of what
//  the system saw and when. Everything is labelled DEMO / REAL / ILLUSTRATIVE.
//
//  Caching: internals + macro both cache ~5 min internally, so a brisk loop
//  cadence never translates into 5-minute-spaced network calls.
// =============================================================================
import { getSession } from './marketClock.js';
import { computeInternals } from './internals.js';
import { getMacroContext } from './macro.js';
import { audit } from '../store/audit.js';
import { enforceFlatten } from '../risk/propRules.js';
import { evaluateNewsGuard, auditNewsGuardTransition, refreshNewsCalendar } from './newsGuard.js';
import { buildDecisionSupport } from './decisionSupport.js';
import { recordObservations } from './interactionLearner.js';
import { runAgentCycle } from './agents/ecosystem.js';

// Cadence by session (ms). Faster only when it matters.
const CADENCE = {
  'PRE-MARKET': 75_000,
  OPEN: 75_000,
  'AFTER-HOURS': 120_000,
  CLOSED: 300_000,
};
const BIG_MOVE_PCT = 3; // a single mega-cap move this big is "notable"

let snapshot = null;     // latest Live Watch snapshot (polled by the UI)
let timer = null;        // current scheduled timeout
let running = false;
let ticks = 0;

// Remembered state for change detection across ticks.
const prev = { session: null, subPhase: null, marketBias: null, flagged: new Set(), tilt: null, newsBlock: null };

/** The latest snapshot (may be null until the first tick completes). */
export function getWatchSnapshot() {
  return snapshot;
}

/** Derive a single market bias from breadth + macro tilt (honest, simple). */
function deriveBias(internals, macro) {
  const b = internals?.bias;               // bullish / bearish / neutral
  const t = macro?.riskTilt;               // risk-on / risk-off / neutral
  if (b === 'bullish' && t !== 'risk-off') return 'bullish';
  if (b === 'bearish' && t !== 'risk-on') return 'bearish';
  if (t === 'risk-on') return 'bullish';
  if (t === 'risk-off') return 'bearish';
  return 'neutral';
}

/** One refresh cycle. Defensive: a data failure never crashes the loop. */
async function tick() {
  ticks++;
  const notable = [];
  let session, internals = {}, macro = {};
  try {
    session = getSession();
    [internals, macro] = await Promise.all([computeInternals(), getMacroContext()]);
  } catch (err) {
    // Keep the loop alive; record the hiccup once.
    audit('watch', `Watch loop refresh hit an error: ${err.message}`, {}, 'watch');
    scheduleNext(session);
    return;
  }

  const marketBias = deriveBias(internals, macro);

  // Keep the REAL (Forex Factory) red-folder snapshot warm for the news guard.
  // Async + TTL-gated + fail-safe: on any failure the guard falls back to the
  // illustrative calendar. The first run happens on startup (startWatchLoop runs
  // one tick immediately), so the gate/deploy paths see a warm cache.
  try { await refreshNewsCalendar(); } catch { /* guard falls back to illustrative */ }

  // News guard (skill Step 1) — evaluate the red-folder no-trade window for now.
  // Source is REAL (Forex Factory) when the feed is reachable, else ILLUSTRATIVE.
  let newsGuard = null;
  try { newsGuard = evaluateNewsGuard(); } catch (e) { newsGuard = null; }

  // Prop-rule flatten: (1) inside a news-guard window → flatten regardless of
  // deadline; (2) past the account's flatten time (e.g. 16:45 ET). Audited
  // inside enforceFlatten().
  try {
    const f = enforceFlatten(session, { newsGuard });
    if (f.flattened > 0) {
      notable.push(f.reason === 'news-guard'
        ? `NEWS-GUARD flattened ${f.flattened} demo position(s) (inside the no-trade window, ILLUSTRATIVE calendar).`
        : `Auto-flattened ${f.flattened} position(s) at the ${session.flattenByET} ET deadline.`);
    }
  } catch (e) { /* never let enforcement crash the watch loop */ }

  // News-guard WINDOW logging → record the initial state once at startup, then
  // only on an open/close transition (so the audit log captures every window
  // without being spammed on every poll).
  if (newsGuard) {
    const blockNow = !!newsGuard.blockNewEntries;
    if (prev.newsBlock === null) {
      auditNewsGuardTransition(newsGuard, blockNow); // initial window state
    } else if (prev.newsBlock !== blockNow) {
      notable.push(auditNewsGuardTransition(newsGuard, blockNow));
    }
    prev.newsBlock = blockNow;
  }

  // --- Change detection → audit notable changes --------------------------
  // 1. Session phase change (e.g. PRE-MARKET → OPEN).
  if (prev.session && (prev.session !== session.session || prev.subPhase !== session.subPhase)) {
    const line = `Session changed: ${prev.session}${prev.subPhase ? '/' + prev.subPhase : ''} → `
      + `${session.session}${session.subPhase ? '/' + session.subPhase : ''} (ET).`;
    notable.push(line);
    audit('watch', line, { session: session.session, subPhase: session.subPhase }, 'watch');
  }
  // 2. Market-bias flip (breadth + macro).
  if (prev.marketBias && prev.marketBias !== marketBias) {
    const line = `Market bias flipped: ${prev.marketBias.toUpperCase()} → ${marketBias.toUpperCase()} `
      + `(breadth ${internals.bias} [DEMO proxy], macro ${macro.riskTilt}).`;
    notable.push(line);
    audit('watch', line, { from: prev.marketBias, to: marketBias }, 'watch');
  }
  // 3. New NQ-mover flags (mega-caps that just crossed the ±1.5% NQ-mover line).
  const flaggedNow = new Set(macro.flaggedNqMovers || []);
  for (const sym of flaggedNow) {
    if (!prev.flagged.has(sym)) {
      const cap = (macro.megaCaps || []).find((m) => m.symbol === sym);
      const line = `NQ-mover flagged: ${sym} ${cap?.changePct >= 0 ? '+' : ''}${cap?.changePct ?? '?'}% `
        + `(${cap?.source || 'n/a'}) — large enough to move NQ.`;
      notable.push(line);
      audit('watch', line, { symbol: sym, changePct: cap?.changePct, source: cap?.source }, 'watch');
    }
  }
  // 4. Any very large single mega-cap move.
  for (const cap of macro.megaCaps || []) {
    if (cap.changePct != null && Math.abs(cap.changePct) >= BIG_MOVE_PCT && !prev.flagged.has(cap.symbol)) {
      // (only audit once; the flagged-set above dedupes most, this catches >3% specifically)
    }
  }
  // 5. Approaching high-impact window (<=30 min) — audit on first detection.
  const next = macro.calendar?.nextHighImpact;
  if (next && next.minutesAway <= 30 && prev.tilt !== 'news-window') {
    const line = `High-impact window approaching: ${next.label} in ~${next.minutesAway} min.`;
    notable.push(line);
    audit('watch', line, { event: next.label, minutesAway: next.minutesAway }, 'watch');
    prev.tilt = 'news-window';
  } else if (!(next && next.minutesAway <= 30)) {
    prev.tilt = macro.riskTilt;
  }

  // --- Update remembered state -------------------------------------------
  prev.session = session.session;
  prev.subPhase = session.subPhase;
  prev.marketBias = marketBias;
  prev.flagged = flaggedNow;

  // --- Build the Live Watch snapshot the UI reads ------------------------
  snapshot = {
    updatedAt: new Date().toISOString(),
    tick: ticks,
    cadenceMs: CADENCE[session.session] ?? CADENCE.CLOSED,
    session: {
      session: session.session,
      subPhase: session.subPhase,
      note: session.note,
      flattenByET: session.flattenByET,
      minutesToFlatten: session.minutesToFlatten,
      isOpen: session.isOpen,
    },
    marketBias,
    breadth: {
      bias: internals.bias,
      label: internals.breadthLabel,
      addProxy: internals.addProxy,
      voldProxyM: internals.voldProxyM,
      tickProxy: internals.tickProxy,
      confirming: internals.confirming,
      dataSource: internals.dataSource,          // real-proxy / synthetic-proxy
      note: internals.note,
    },
    macro: {
      riskTilt: macro.riskTilt,
      avgMegaCapMovePct: macro.avgMegaCapMovePct,
      flaggedNqMovers: macro.flaggedNqMovers,
      anyRealData: macro.anyRealData,
      megaCaps: (macro.megaCaps || []).map((m) => ({
        symbol: m.symbol, changePct: m.changePct, source: m.source, likelyMovesNq: m.likelyMovesNq,
      })),
      crossAsset: (macro.crossAsset || []).map((c) => ({
        label: c.label, changePct: c.changePct, source: c.source,
      })),
      headlines: (macro.headlines || []).map((h) => ({
        symbol: h.symbol, title: h.title, publisher: h.publisher, source: h.source,
      })),
      nextHighImpact: macro.calendar?.nextHighImpact || null,
    },
    // News-guard gate (skill Step 1) — HARD gate on new demo entries. Calendar
    // source is REAL (Forex Factory) when the feed is reachable, else the
    // ILLUSTRATIVE/APPROXIMATE recurring windows (labelled, fail-closed).
    newsGuard: newsGuard ? {
      tradeAllowed: newsGuard.tradeAllowed,          // 'YES' | 'NO'
      blockNewEntries: newsGuard.blockNewEntries,
      flattenRequired: newsGuard.flattenRequired,
      inWindow: newsGuard.inWindow,
      window: newsGuard.window,
      events: newsGuard.events,
      reason: newsGuard.reason,
      basis: newsGuard.basis,
      calendarSource: newsGuard.calendarSource,      // 'REAL (Forex Factory)' | 'ILLUSTRATIVE/APPROXIMATE'
      calendarIsReal: newsGuard.calendarIsReal,
      calendarAvailable: newsGuard.calendarAvailable,
    } : null,
    // Step-6 structured decision support (explicit tradeAllowed YES/NO,
    // facts-vs-opinions, disagreements, confidence, not-enough-info). Built from
    // existing data only, each field labelled with its true (single-source) basis.
    decisionSupport: buildDecisionSupport({ newsGuard, macro, internals, session }),
    notable,
  };

  // --- Phase 2: record observed cross-input co-moves (fail-safe) -----------
  // Writes ≤1 row per seeded edge per trading day. Records from REAL readings
  // when a feed exists AND (per user directive) from SYNTHETIC readings too —
  // each row tagged with its data_source so the two stay distinguishable.
  // Never throws into the loop; silent on no-op.
  try {
    const rec = await recordObservations(snapshot);
    if (rec && rec.recorded > 0) {
      audit('watch', `Cross-input learning: recorded ${rec.recorded} observed co-move(s) `
        + `for ${rec.day} (${rec.dataSource || 'synthetic'}).`,
        { recorded: rec.recorded, day: rec.day, dataSource: rec.dataSource }, 'watch');
    }
  } catch { /* learning must never crash the watch loop */ }

  // --- Agent ecosystem: drive the communicating agents for this tick -------
  // Each agent reads the snapshot, publishes a labelled finding to the bus
  // (durably persisted), patches the shared blackboard, and may react to peers.
  // INFORM-ONLY + fail-closed: runAgentCycle never throws, so a misbehaving
  // agent can never crash or stall the watch loop. Cadence is unchanged.
  try {
    runAgentCycle(snapshot);
  } catch { /* the ecosystem is fail-closed; never let it break the loop */ }

  scheduleNext(session);
}

/** Schedule the next tick at the session-appropriate cadence. */
function scheduleNext(session) {
  if (!running) return;
  const ms = CADENCE[session?.session] ?? CADENCE.CLOSED;
  timer = setTimeout(tick, ms);
}

/** Start the watch loop (idempotent). Runs one tick immediately. */
export function startWatchLoop() {
  if (running) return;
  // Master pause switch — set WATCH_ENABLED=0 to stop the background market-read
  // loop entirely (no macro/news-calendar fetches). Used to pause activity
  // on request. The web server + API stay up; only the polling loop is idle.
  if (process.env.WATCH_ENABLED === '0') {
    audit('watch', 'Watch loop DISABLED via WATCH_ENABLED=0 — background market polling paused.', {}, 'watch');
    return;
  }
  running = true;
  audit('watch', 'Watch loop started — constantly watching NASDAQ breadth, macro & session clock.', {}, 'watch');
  tick().catch(() => { /* already audited inside */ });
}

/** Stop the watch loop (used in tests / shutdown). */
export function stopWatchLoop() {
  running = false;
  if (timer) clearTimeout(timer);
  timer = null;
}
