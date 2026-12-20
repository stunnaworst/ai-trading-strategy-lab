// =============================================================================
//  journal.js — DAILY TRADING JOURNAL (assembled from REAL data only).
//
//  Produces a trading-journal view of a single ET trading day: the thought
//  process (what the system observed, decided and acted on) and the performance
//  (trades taken, wins/losses, running PnL, rule/guard events).
//
//  HONESTY: nothing here is invented. Every line is derived from data the system
//  actually recorded:
//    • the append-only AUDIT LOG (store/audit.js) — the timestamped trail of
//      data pulls, research, votes, approvals, orders and rule events; and
//    • the DEMO TRADE BOOK (store positions) — real opened/closed demo trades
//      with their entry/exit/PnL/close-reason.
//  The "thought process" is a grouping of the real audit messages, not an LLM
//  narration. All trades are DEMO / simulated (Phase 1 — no real orders).
// =============================================================================
import { state } from '../store/store.js';
import { getAudit } from '../store/audit.js';
import { easternIsoDate } from './marketClock.js';
import { evaluateRules } from '../risk/propRules.js';

// Which audit categories map to which journal "chapter" of the day.
const PHASE_OF = {
  data: 'Market data & context',
  research: 'Research & signals',
  pipeline: 'Research & signals',
  'news-guard': 'Risk & guards',
  signal: 'Research & signals',
  vote: 'Agent decisions',
  approval: 'Agent decisions',
  deploy: 'Execution',
  order: 'Execution',
  demoTrading: 'Execution',
  propRules: 'Risk & guards',
  risk: 'Risk & guards',
  watch: 'Market data & context',
  kill: 'Risk & guards',
  accounts: 'Account & setup',
  system: 'Account & setup',
};
const PHASE_ORDER = [
  'Account & setup',
  'Market data & context',
  'Research & signals',
  'Agent decisions',
  'Execution',
  'Risk & guards',
];

const money = (n) => `${n < 0 ? '-' : ''}$${Math.abs(n).toFixed(2)}`;
const timeET = (iso) =>
  new Date(iso).toLocaleTimeString('en-US', {
    timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
  });

/**
 * Build the journal for one ET trading day.
 * @param {string} [etDate]  ISO date (YYYY-MM-DD) in ET; defaults to today ET.
 * @returns {object} structured journal (also carries a `markdown` rendering)
 */
export function buildDailyJournal(etDate) {
  const day = etDate || easternIsoDate(new Date());

  // --- Real audit entries for this ET day ----------------------------------
  const entries = getAudit(false).filter((e) => easternIsoDate(new Date(e.ts)) === day);

  // --- Real demo trades touching this ET day -------------------------------
  const openedToday = state.positions.filter(
    (p) => p.openedAt && easternIsoDate(new Date(p.openedAt)) === day,
  );
  const closedToday = state.positions.filter(
    (p) => p.status === 'closed' && p.closedAt && easternIsoDate(new Date(p.closedAt)) === day,
  );
  const stillOpen = state.positions.filter(
    (p) => p.status === 'open' && p.openedAt && easternIsoDate(new Date(p.openedAt)) === day,
  );

  // --- Performance (from real closed trades) -------------------------------
  const wins = closedToday.filter((p) => (p.pnl || 0) > 0);
  const losses = closedToday.filter((p) => (p.pnl || 0) < 0);
  const scratches = closedToday.filter((p) => (p.pnl || 0) === 0);
  const netPnl = closedToday.reduce((s, p) => s + (p.pnl || 0), 0);
  const grossWin = wins.reduce((s, p) => s + p.pnl, 0);
  const grossLoss = losses.reduce((s, p) => s + p.pnl, 0);
  const biggestWin = wins.reduce((m, p) => (p.pnl > m ? p.pnl : m), 0);
  const biggestLoss = losses.reduce((m, p) => (p.pnl < m ? p.pnl : m), 0);
  const winRate = closedToday.length ? (wins.length / closedToday.length) * 100 : 0;

  const trades = [...closedToday]
    .sort((a, b) => new Date(a.closedAt) - new Date(b.closedAt))
    .map((p) => ({
      id: p.id,
      symbol: p.symbol,
      strategy: p.strategyName || null,
      side: p.side,
      qty: p.qty,
      entry: p.entry,
      exit: p.exit,
      pnl: +(p.pnl || 0).toFixed(2),
      reason: p.closeReason || null,
      openedAt: p.openedAt,
      closedAt: p.closedAt,
      holdSeconds: p.openedAt && p.closedAt
        ? +((new Date(p.closedAt) - new Date(p.openedAt)) / 1000).toFixed(1)
        : null,
    }));

  // --- Thought process: group real audit messages into day chapters --------
  const chapters = new Map(PHASE_ORDER.map((p) => [p, []]));
  for (const e of entries) {
    const phase = PHASE_OF[e.type] || 'Account & setup';
    chapters.get(phase).push({ time: timeET(e.ts), type: e.type, actor: e.actor, message: e.message });
  }
  const thoughtProcess = PHASE_ORDER
    .map((phase) => ({ phase, events: chapters.get(phase) }))
    .filter((c) => c.events.length > 0);

  // --- Notable rule / guard events (real audit lines) ----------------------
  const ruleEvents = entries
    .filter((e) => e.type === 'propRules' || e.type === 'risk' || e.type === 'news-guard' || e.type === 'kill')
    .map((e) => ({ time: timeET(e.ts), type: e.type, message: e.message }));

  // --- Current standing (live snapshot) ------------------------------------
  let rules = null;
  try { rules = evaluateRules(); } catch { rules = null; }

  const summary = {
    date: day,
    tradesClosed: closedToday.length,
    tradesOpened: openedToday.length,
    stillOpen: stillOpen.length,
    wins: wins.length,
    losses: losses.length,
    scratches: scratches.length,
    winRatePct: +winRate.toFixed(1),
    netPnl: +netPnl.toFixed(2),
    grossWin: +grossWin.toFixed(2),
    grossLoss: +grossLoss.toFixed(2),
    biggestWin: +biggestWin.toFixed(2),
    biggestLoss: +biggestLoss.toFixed(2),
    auditEvents: entries.length,
    halted: rules?.halted ?? false,
    haltReason: rules?.haltReason ?? null,
  };

  const journal = {
    ok: true,
    mode: 'demo',
    disclaimer: 'All trades are DEMO / simulated (Phase 1 — no real orders). This journal is assembled '
      + 'verbatim from the system’s own append-only audit log and demo trade book; no commentary is invented.',
    summary,
    trades,
    thoughtProcess,
    ruleEvents,
    standing: rules ? {
      netLiq: rules.netLiq,
      equity: rules.equity,
      dailyLossLimit: rules.dailyLossLimit,
      lossStop: rules.lossStop,
      frequencyGuards: rules.frequencyGuards,
      trailingDrawdown: rules.trailingDrawdown,
    } : null,
  };
  journal.markdown = renderMarkdown(journal);
  return journal;
}

/** Render the structured journal as a human-readable markdown document. */
function renderMarkdown(j) {
  const s = j.summary;
  const L = [];
  L.push(`# Trading Journal — ${s.date} (ET)`);
  L.push('');
  L.push(`_${j.disclaimer}_`);
  L.push('');
  L.push('## Performance');
  L.push('');
  L.push(`- Net P&L: **${money(s.netPnl)}** across ${s.tradesClosed} closed trade(s)`);
  L.push(`- Record: ${s.wins}W / ${s.losses}L${s.scratches ? ` / ${s.scratches} scratch` : ''} (win rate ${s.winRatePct}%)`);
  L.push(`- Gross win ${money(s.grossWin)} · gross loss ${money(s.grossLoss)}`);
  if (s.wins) L.push(`- Biggest win ${money(s.biggestWin)}${s.losses ? ` · biggest loss ${money(s.biggestLoss)}` : ''}`);
  L.push(`- Opened today: ${s.tradesOpened} · still open: ${s.stillOpen}`);
  if (s.halted) L.push(`- **Status: HALTED — ${s.haltReason}**`);
  L.push('');

  if (j.trades.length) {
    L.push('## Trades');
    L.push('');
    L.push('| # | Time (ET) | Symbol | Side | Qty | Entry | Exit | Hold | P&L | Reason |');
    L.push('|---:|---|---|---|---:|---:|---:|---:|---:|---|');
    j.trades.forEach((t, i) => {
      L.push(`| ${i + 1} | ${timeET(t.closedAt)} | ${t.symbol} | ${t.side} | ${t.qty} | ${t.entry} | ${t.exit ?? '—'} | ${t.holdSeconds != null ? `${t.holdSeconds}s` : '—'} | ${money(t.pnl)} | ${t.reason || '—'} |`);
    });
    L.push('');
  }

  if (j.thoughtProcess.length) {
    L.push('## Thought process (from the audit trail)');
    L.push('');
    for (const c of j.thoughtProcess) {
      L.push(`### ${c.phase}`);
      for (const e of c.events) L.push(`- \`${e.time}\` **${e.type}** — ${e.message}`);
      L.push('');
    }
  }

  if (j.ruleEvents.length) {
    L.push('## Rule & guard events');
    L.push('');
    for (const e of j.ruleEvents) L.push(`- \`${e.time}\` **${e.type}** — ${e.message}`);
    L.push('');
  }

  if (!j.trades.length && !j.thoughtProcess.length) {
    L.push('_No recorded activity for this ET trading day yet._');
  }
  return L.join('\n');
}
