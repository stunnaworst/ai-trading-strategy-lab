// =============================================================================
//  tradingview.js — the price book, and the optional TradingView webhook.
//
//  The bars normally come from the free feed (freeFeed.js calls ingestFree).
//  The webhook is the optional second way in: a Pine script on the owner's own
//  paid TradingView plan posts the bars. While it is sending, it is used instead
//  of the free feed and the agent does not approve trades, because TradingView's
//  terms do not allow automated decisions on its data (see autopilot.js).
//
//  Webhook message (one JSON object per alert):
//    { "v":1, "key":"<webhook key>", "tf":"1",
//      "bars": { "MNQ": { "pv":2, "tick":0.25, "b":[[tMin,o,h,l,c,v], ...] }, ... } }
//    tMin = bar OPEN time in minutes since 1970 UTC.
//    pv / tick = TradingView's own point value and tick size for that contract.
//
//  FAIL CLOSED: a malformed message is refused whole. A contract whose point
//  value or tick disagrees with ours is blocked from trading. No message for 3
//  minutes means "stale" and new entries stop. Prices are never made up.
// =============================================================================
import { TRADINGVIEW, FREE_FEED } from '../config.js';
import { TRADEABLE, contractSpec, onTick } from './contracts.js';
import { upsertTvBars, loadTvBars, pruneTvBars, deleteTvBars, getMeta, setMeta } from '../store/db.js';
import { audit } from '../store/audit.js';
import { futuresSession, tradingDayKey } from './marketClock.js';

const MIN = 60_000;
const MAX_BARS_PER_SYMBOL = 400;
const KEEP_IN_MEMORY = 2000;

// Newest bars per symbol, loaded from SQLite at boot so a restart loses nothing.
const book = new Map();
for (const c of TRADEABLE) book.set(c.symbol, loadTvBars(c.symbol, KEEP_IN_MEMORY));

let lastMessageAt = Number(getMeta('tvLastMessageAt')) || 0; // TradingView only
let lastFreeAt = Number(getMeta('freeLastAt')) || 0;         // free feed only

export const SOURCES = { cnbc: 'Free futures feed (CNBC)', tradingview: 'TradingView alerts' };
/** TradingView is in use while its messages are recent. */
export const tradingViewActive = (now = Date.now()) => lastMessageAt > 0 && now - lastMessageAt <= TRADINGVIEW.messageStaleMs;
export const activeSource = (now = Date.now()) => (tradingViewActive(now) ? 'tradingview' : 'cnbc');

// Contract values TradingView reported, kept across restarts for the size check.
let specs = {};
try { specs = JSON.parse(getMeta('tvSpecs') || '{}'); } catch { specs = {}; }
let lastPruneAt = 0;
const listeners = [];
const rollListeners = [];

/** Register a callback that receives { symbol: changedBars[] } per message. */
export function onBars(fn) { listeners.push(fn); }
/** Register a callback that receives [symbols] just before a contract change. */
export function onContractChange(fn) { rollListeners.push(fn); }

// ---------------------------------------------------------------------------
//  Validation
// ---------------------------------------------------------------------------
class BadMessage extends Error {}
const bad = (msg) => { throw new BadMessage(msg); };
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

/** Check a parsed message and turn it into { SYMBOL: {pv, tick, bars[]} }. */
export function parseMessage(msg, now = Date.now()) {
  if (!msg || typeof msg !== 'object' || Array.isArray(msg)) bad('message is not a JSON object');
  if (msg.v !== 1) bad('unsupported message version');
  if (String(msg.tf) !== '1') bad('the script must run on a 1-minute chart');
  if (!msg.bars || typeof msg.bars !== 'object' || Array.isArray(msg.bars)) bad('no bars in message');

  const out = {};
  for (const [symbol, s] of Object.entries(msg.bars)) {
    const spec = contractSpec(symbol);
    if (!spec || spec.symbol !== symbol) bad(`unknown contract "${String(symbol).slice(0, 12)}"`);
    if (!isNum(s?.pv) || !isNum(s?.tick)) bad(`${symbol}: missing point value or tick size`);
    if (!Array.isArray(s.b)) bad(`${symbol}: bars missing`);
    if (s.b.length > MAX_BARS_PER_SYMBOL) bad(`${symbol}: too many bars`);
    const byTime = new Map();
    for (const row of s.b) {
      if (!Array.isArray(row) || row.length !== 6 || !row.every(isNum)) bad(`${symbol}: malformed bar`);
      const [tMin, open, high, low, close, volume] = row;
      const t = tMin * MIN;
      if (!Number.isInteger(tMin) || t > now + 5_000 || t < now - TRADINGVIEW.retentionMs) bad(`${symbol}: bar time out of range`);
      if (low <= 0 || high < Math.max(open, close) || low > Math.min(open, close) || volume < 0) bad(`${symbol}: impossible OHLC values`);
      if (![open, high, low, close].every((p) => onTick(p, spec.tickSize))) bad(`${symbol}: price is not on the ${spec.tickSize} tick`);
      byTime.set(t, { t, open, high, low, close, volume });
    }
    out[symbol] = { pv: s.pv, tick: s.tick, bars: [...byTime.values()].sort((a, b) => a.t - b.t) };
  }
  if (!Object.values(out).some((s) => s.bars.length)) bad('no bars in message');
  return out;
}

/**
 * Store one webhook message and hand the new bars to the trading engine.
 * Returns { ok, accepted } or { ok:false, error }.
 */
export function ingest(msg, now = Date.now()) {
  let parsed;
  try { parsed = parseMessage(msg, now); } catch (e) {
    if (!(e instanceof BadMessage)) throw e;
    if (lastRejectAt < now - 10 * MIN) { // at most one audit line per 10 minutes
      lastRejectAt = now;
      audit('data', `TradingView message refused: ${e.message}.`, {}, 'tradingview');
    }
    return { ok: false, error: e.message };
  }

  for (const [symbol, s] of Object.entries(parsed)) {
    const spec = contractSpec(symbol);
    const match = s.pv === spec.pointValue && s.tick === spec.tickSize;
    if (specs[symbol]?.match !== match) {
      audit('data', match
        ? `${symbol} contract check passed: TradingView and the lab both use $${s.pv} per point and a ${s.tick} tick.`
        : `${symbol} BLOCKED: TradingView reports $${s.pv} per point and a ${s.tick} tick, the lab uses $${spec.pointValue} and ${spec.tickSize}.`,
      { symbol, tradingView: { pv: s.pv, tick: s.tick } }, 'tradingview');
    }
    specs[symbol] = { pv: s.pv, tick: s.tick, match, checkedAt: new Date(now).toISOString() };
  }

  if (!lastMessageAt || now - lastMessageAt > TRADINGVIEW.messageStaleMs) {
    audit('data', 'TradingView feed connected: bars are arriving.', { contracts: Object.keys(parsed) }, 'tradingview');
  }
  lastMessageAt = now;
  setMeta('tvLastMessageAt', now);
  setMeta('tvSpecs', JSON.stringify(specs));
  return { ok: true, accepted: store(Object.fromEntries(Object.entries(parsed).map(([k, s]) => [k, s.bars])), now) };
}

/** Save bars, update memory and hand the new ones to the trading engine. */
function store(bySymbol, now) {
  const changed = upsertTvBars(bySymbol, now);
  for (const [symbol, bars] of Object.entries(changed)) mergeIntoMemory(symbol, bars);
  if (now - lastPruneAt > 6 * 3600_000) { lastPruneAt = now; pruneTvBars(now - TRADINGVIEW.retentionMs); }
  for (const fn of listeners) fn(changed, now);
  return Object.values(changed).reduce((n, b) => n + b.length, 0);
}

/**
 * Store finished bars from the free feed.
 * @param {Array<{root, symbols, contract, bars}>} batches one per index
 */
export function ingestFree(batches, now = Date.now()) {
  const bySymbol = {};
  for (const { root, symbols, contract, bars } of batches) {
    // When the front contract changes, prices jump. Old bars would make a false
    // signal and a false profit or loss, so they are dropped first.
    const known = getMeta(`feedContract:${root}`);
    if (known && known !== contract) {
      for (const fn of rollListeners) fn(symbols);
      for (const s of symbols) { deleteTvBars(s); book.set(s, []); }
      audit('data', `${root} moved to a new contract month (${known} to ${contract}). Older bars were cleared.`, {}, 'feed');
    }
    if (known !== contract) setMeta(`feedContract:${root}`, contract);
    for (const s of symbols) bySymbol[s] = bars;
  }
  if (now - lastFreeAt > TRADINGVIEW.messageStaleMs) audit('data', 'Free price feed connected: NQ and ES futures bars are arriving.', {}, 'feed');
  lastFreeAt = now;
  setMeta('freeLastAt', now);
  return store(bySymbol, now);
}
let lastRejectAt = 0;

function mergeIntoMemory(symbol, bars) {
  if (!bars.length) return;
  const byTime = new Map(book.get(symbol).map((b) => [b.t, b]));
  for (const b of bars) byTime.set(b.t, b);
  book.set(symbol, [...byTime.values()].sort((a, b) => a.t - b.t).slice(-KEEP_IN_MEMORY));
}

// ---------------------------------------------------------------------------
//  Reading the feed
// ---------------------------------------------------------------------------

/** 1-minute bars held for a symbol, oldest first. */
export const minuteBars = (symbol) => book.get(symbol) || [];

/** The newest bar for a symbol, or null. */
export const lastBar = (symbol) => minuteBars(symbol).at(-1) || null;

/**
 * Group 1-minute bars into `minutes`-long bars. The newest bucket is dropped
 * until its last minute has been seen, so signals only read finished bars.
 */
export function aggregate(bars, minutes) {
  if (minutes === 1) return bars.slice();
  const size = minutes * MIN;
  const out = [];
  for (const b of bars) {
    const t = Math.floor(b.t / size) * size;
    const cur = out.at(-1);
    if (cur?.t === t) {
      cur.high = Math.max(cur.high, b.high);
      cur.low = Math.min(cur.low, b.low);
      cur.close = b.close;
      cur.volume += b.volume;
    } else out.push({ ...b, t });
  }
  const last = out.at(-1);
  if (last && bars.at(-1).t < last.t + size - MIN) out.pop();
  return out;
}

/**
 * Feed state for one contract:
 *   waiting  never received        live     newest bar is current
 *   delayed  usable but late       stale    no recent message: entries blocked
 *   closed   futures session shut  mismatch contract values disagree: blocked
 */
export function feedStatus(symbol, now = Date.now()) {
  const bar = lastBar(symbol);
  const source = activeSource(now);
  const tv = source === 'tradingview';
  const spec = tv ? specs[symbol] : null; // only TradingView reports contract values
  const base = { source, symbol, lastBarAt: bar ? bar.t + MIN : null, bars: minuteBars(symbol).length, spec: spec || null };
  if (!bar) return { ...base, state: 'waiting', usable: false, note: 'Waiting for the first prices.' };
  if (spec && !spec.match) return { ...base, state: 'mismatch', usable: false, note: 'TradingView reports different contract values, so this contract is blocked.' };
  const lagMs = Math.max(0, now - (bar.t + MIN));
  const sess = futuresSession(new Date(now), '17:00');
  if (!sess.open) return { ...base, lagMs, state: 'closed', usable: false, note: sess.reason };
  const messageAt = tv ? lastMessageAt : lastFreeAt;
  if (now - messageAt > TRADINGVIEW.messageStaleMs || lagMs > (tv ? TRADINGVIEW.maxLagMs : FREE_FEED.maxLagMs)) {
    return {
      ...base, lagMs, state: 'stale', usable: false,
      note: sess.minutesIntoSession < 5 ? 'The session just opened. Waiting for its first prices.'
        : 'No fresh prices. New trades are blocked until they resume.',
    };
  }
  if (lagMs > TRADINGVIEW.liveLagMs) {
    return { ...base, lagMs, state: 'delayed', usable: true, note: `Prices are about ${Math.round(lagMs / MIN)} minutes behind the market.` };
  }
  return { ...base, lagMs, state: 'live', usable: true, note: tv ? 'Current bars from your TradingView alert.' : 'Finished 1-minute bars, about a minute behind the market.' };
}

/** Change since the current session's first bar, in percent (null if none). */
export function sessionChangePct(symbol, now = Date.now()) {
  const day = tradingDayKey(new Date(now));
  const bars = minuteBars(symbol);
  // Bars are in time order, so search for the first one of today's session.
  let lo = 0;
  let hi = bars.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (tradingDayKey(new Date(bars[mid].t)) < day) lo = mid + 1; else hi = mid;
  }
  if (lo === bars.length) return null;
  return ((bars.at(-1).close - bars[lo].open) / bars[lo].open) * 100;
}

/** Whole-feed summary. Prices are included only when `withPrices` is true. */
export function feedSummary({ withPrices = false, now = Date.now() } = {}) {
  const contracts = TRADEABLE.map((c) => {
    const s = feedStatus(c.symbol, now);
    return {
      ...s, label: c.label, micro: c.micro, pointValue: c.pointValue, tickSize: c.tickSize,
      ...(withPrices && s.bars ? {
        price: lastBar(c.symbol).close,
        changePct: sessionChangePct(c.symbol, now),
        spark: minuteBars(c.symbol).slice(-60).map((b) => b.close),
      } : {}),
    };
  });
  const order = ['live', 'delayed', 'mismatch', 'stale', 'closed', 'waiting'];
  const state = order.find((s) => contracts.some((c) => c.state === s));
  const source = activeSource(now);
  return {
    state, source, sourceName: SOURCES[source], contracts,
    lastMessageAt: (source === 'tradingview' ? lastMessageAt : lastFreeAt) || null,
  };
}
