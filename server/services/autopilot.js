// =============================================================================
//  autopilot.js — the agent that approves demo trades by itself.
//
//  Each time a 5-minute bar finishes, it runs the same analysis as the "Run"
//  button on MNQ and MES, picks the best setup that passes every rule below, and
//  approves it. The order then goes through the exact checks a manual approval
//  goes through (demoTrading.approve): sizing, limits, news window, session.
//
//  A setup must have: a buy signal now, 3+ of 7 checklist points, a 66%+ agent
//  vote with no rejection from the risk or checklist agents, and a signal that
//  has not been traded already. One trade at a time.
//
//  It steps aside when the admin switches to manual, when a limit or the kill
//  switch is on, in news windows, near the close, for 30 minutes after a loss,
//  and when TradingView is the price source (TradingView's terms do not allow
//  automated decisions on its data).
// =============================================================================
import { AGENT, TRADINGVIEW, PRIMARY_FOCUS } from '../config.js';
import { state } from '../store/store.js';
import { getMeta, setMeta, insertApproval } from '../store/db.js';
import { audit } from '../store/audit.js';
import { canTrade, openPositions, practicePositions } from '../risk/riskManager.js';
import { preTradeCheck, ruleConfig } from '../risk/propRules.js';
import { futuresSession, nowEasternMinutes, tradingDayKey } from './marketClock.js';
import { evaluateNewsGuard } from './newsGuard.js';
import { feedStatus, tradingViewActive } from './tradingview.js';
import { getOHLCV, readiness } from './dataService.js';
import { analyse } from './pipeline.js';
import { approve, cancelPending, listPending } from './demoTrading.js';

const load = (key, fallback) => { try { return JSON.parse(getMeta(key)) ?? fallback; } catch { return fallback; } };
let lastDecision = load('agentLastDecision', null);
let traded = load('agentTradedSignals', []);
let lastBarT = 0;
let busy = false;

export const approvalMode = () => (getMeta('approvalMode') === 'manual' ? 'manual' : 'agent');

export function setApprovalMode(mode) {
  if (!['agent', 'manual'].includes(mode)) throw Object.assign(new Error('Choose agent or manual.'), { status: 400 });
  if (mode === approvalMode()) return mode;
  setMeta('approvalMode', mode);
  if (mode === 'manual') cancelPending('approval was switched to you.');
  audit('approval', mode === 'agent' ? 'The agent now approves demo trades.' : 'You now approve demo trades. The agent only watches.', {}, 'admin');
  return mode;
}

/** The first reason the agent should not look for a trade, or null. */
export function preflight(now = Date.now()) {
  const date = new Date(now);
  const stop = (code, headline, detail) => ({ code, headline, detail });
  if (approvalMode() === 'manual') return stop('manual', 'You approve the trades', 'The agent is watching only. Run the analysis and review a setup to trade it.');
  const session = futuresSession(date, ruleConfig().flattenBy);
  if (state.risk.killSwitch) return stop('stopped', 'Stopped by the kill switch', 'Nothing opens until you turn trading back on.');
  const gate = canTrade();
  if (!gate.ok) return stop('stopped', 'Done trading for now', gate.reason);
  const [open] = openPositions();
  if (open) return stop('holding', `In a trade: ${open.qty} ${open.symbol}`, 'It closes at its stop, its target or the daily close. The agent looks again after that.');
  if (!session.open) return stop('closed', 'Market closed', session.reason);
  const [order] = listPending();
  if (order) return stop('ordering', `Opening ${order.qty} ${order.symbol}`, 'The order fills on the next 1-minute bar.');
  const news = evaluateNewsGuard(date);
  if (news.blockNewEntries) return stop('news', 'Waiting out the news', news.window ? `No trades from ${news.window.startET} to ${news.window.endET}.` : 'The news calendar is unavailable, so no trades.');
  if (session.minutesToFlatten <= AGENT.noEntryBeforeFlattenMin) return stop('closing', 'Done until the next session', `No new trades in the last ${AGENT.noEntryBeforeFlattenMin} minutes before ${session.flattenAt} ET.`);
  if (tradingViewActive(now)) return stop('tradingview', 'Waiting for you', 'TradingView alerts are the price source, and its terms do not allow automated decisions. Approve trades yourself, or stop the alert.');
  const feed = feedStatus(PRIMARY_FOCUS, now);
  if (!feed.usable) return stop('feed', 'Waiting for prices', feed.note);
  const loss = practicePositions().filter((p) => p.status === 'closed' && p.pnl < 0).map((p) => Date.parse(p.closedAt)).sort((a, b) => b - a)[0];
  if (loss && now - loss < AGENT.pauseAfterLossMs) return stop('paused', 'Pausing after a loss', `It looks again in ${Math.ceil((AGENT.pauseAfterLossMs - (now - loss)) / 60_000)} minutes.`);
  const rules = preTradeCheck({ side: 'long', symbol: PRIMARY_FOCUS, now: date });
  if (!rules.ok) return stop('stopped', 'Waiting', rules.blocks[0]);
  return null;
}

/** Why a setup cannot be approved, or null if it can. */
export function setupProblem(s, signalKey) {
  if (s.signal !== 'long') return 'No buy signal';
  if (traded.includes(signalKey)) return 'Already traded this signal';
  if ((s.confluence?.score ?? 0) < AGENT.minChecks) return `Checklist too low, needs ${AGENT.minChecks}`;
  if (s.votes?.some((v) => v.vote === 'reject' && ['execution', 'confluence'].includes(v.agentId))) return 'Rejected by a risk check';
  if ((s.consensus?.score ?? 0) < AGENT.minConsensus) return `Agent vote too low, needs ${AGENT.minConsensus}%`;
  return null;
}

/** One look at the market. Returns the decision, or null if it stood aside. */
export async function decide(now = Date.now()) {
  if (preflight(now)) return null;
  const found = [];
  for (const symbol of AGENT.symbols) {
    if (!feedStatus(symbol, now).usable || !(await readiness(symbol, AGENT.timeframe)).ok) continue;
    const run = await analyse({ symbol, timeframe: AGENT.timeframe });
    for (const s of run.strategies) {
      const key = `${symbol}:${s.id}:${s.signalSince}`;
      found.push({ run, s, key, problem: setupProblem(s, key) });
    }
  }
  if (!found.length) return null;
  found.sort((a, b) => !!a.problem - !!b.problem || b.s.composite - a.s.composite);

  let chosen = null;
  for (const f of found) {
    if (f.problem || chosen) continue;
    if (approvalMode() !== 'agent') return null; // switched while analysing
    const r = await approve({ strategyId: f.s.id, runId: f.run.runId, approvedBy: 'agent' });
    if (!r.ok) { f.problem = r.error; continue; }
    chosen = { ...f, qty: r.sizing.qty, risk: r.sizing.riskAmount };
    traded = [...traded, f.key].slice(-60);
    setMeta('agentTradedSignals', JSON.stringify(traded));
    insertApproval({
      ts: new Date().toISOString(), strategyId: f.s.id, decision: 'approved', actor: 'agent',
      summary: `${r.sizing.qty} ${f.run.symbol}, checklist ${f.s.confluence.score}/7, vote ${f.s.consensus.score}%`,
    });
  }
  const best = chosen || found[0];
  state.lastRun = best.run;

  const signals = found.filter((f) => f.s.signal === 'long').length;
  const summary = chosen
    ? `Approved ${chosen.qty} ${chosen.run.symbol}, ${chosen.s.name}. It risks $${Math.round(chosen.risk).toLocaleString('en-US')} at the stop.`
    : signals === 0 ? `No trade. None of the ${found.length} setups has a buy signal.`
      : `No trade. ${signals} of ${found.length} setups ${signals === 1 ? 'has' : 'have'} a buy signal, but none passed every check.`;
  if (!chosen && summary !== lastDecision?.summary) audit('approval', `Agent: ${summary}`, {}, 'agent');
  lastDecision = {
    at: new Date().toISOString(), runId: best.run.runId, approved: !!chosen, summary,
    setups: found.map((f) => ({
      symbol: f.run.symbol, name: f.s.name, buySignal: f.s.signal === 'long',
      checks: f.s.confluence?.score ?? 0, vote: f.s.consensus.score,
      approved: !!chosen && f.key === chosen.key,
      verdict: chosen && f.key === chosen.key ? 'Approved' : f.problem || 'A better setup was chosen',
    })),
  };
  setMeta('agentLastDecision', JSON.stringify(lastDecision));
  return lastDecision;
}

/** Called after every price update: decide once per finished 5-minute bar. */
export async function onNewBars() {
  if (busy) return;
  busy = true;
  try {
    const { bars } = await getOHLCV(PRIMARY_FOCUS, AGENT.timeframe);
    const t = bars.at(-1)?.t;
    if (!t || t <= lastBarT) return;
    lastBarT = t;
    await decide();
  } catch (e) {
    console.error('Agent failed:', e);
    audit('approval', `The agent could not finish its check: ${e.message}. No trade was approved.`, {}, 'agent');
  } finally { busy = false; }
}

/** Everything the page shows about the agent. Holds no prices: visitors see it. */
export function agentStatus(now = Date.now()) {
  const date = new Date(now);
  const flattenBy = ruleConfig().flattenBy;
  const session = futuresSession(date, flattenBy);
  const news = evaluateNewsGuard(date);
  const hold = preflight(now);
  const nextCheck = Math.ceil((now + 1) / (TRADINGVIEW.timeframes[AGENT.timeframe] * 60_000)) * TRADINGVIEW.timeframes[AGENT.timeframe] * 60_000;
  const today = tradingDayKey(date);
  // News times are for the current calendar day, so after 6 PM they are past.
  const daytime = nowEasternMinutes(date) < 18 * 60;
  return {
    mode: approvalMode(),
    state: hold?.code || 'watching',
    headline: hold?.headline || 'Watching for a setup',
    detail: hold?.detail || 'It checks MNQ and MES after every 5-minute bar and approves a trade when all its rules pass.',
    nextCheckAt: hold ? null : new Date(nextCheck + 20_000).toISOString(),
    session: { open: session.open, tradingDay: session.tradingDay, flattenAt: session.flattenAt, earlyClose: session.earlyClose, minutesIntoSession: session.minutesIntoSession },
    news: daytime && news.sessionToday && news.window ? { startMin: news.window.startMin, endMin: news.window.endMin, startET: news.window.startET, endET: news.window.endET, real: news.calendarIsReal } : null,
    rules: { ...AGENT },
    tradesToday: practicePositions().filter((p) => tradingDayKey(new Date(p.openedAt)) === today).length,
    lastDecision,
  };
}
