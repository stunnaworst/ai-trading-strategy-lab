// =============================================================================
//  freeFeed.js — free NQ and ES futures prices, no account needed.
//
//  Once a minute, while futures are open, this reads the public 1-minute bars
//  behind CNBC's own futures charts (front-month NQ and ES). MNQ is priced from
//  the NQ bars and MES from the ES bars: same index, same 0.25 tick.
//
//  It is an unofficial source: no key, no contract, no promise it keeps working.
//  So it FAILS CLOSED: a wrong-looking answer is refused, errors back off, and
//  when bars stop the feed turns stale and new trades are blocked.
// =============================================================================
import { FREE_FEED, INGESTION } from '../config.js';
import { audit } from '../store/audit.js';
import { getMeta } from '../store/db.js';
import { futuresSession } from './marketClock.js';
import { contractSpec, onTick } from './contracts.js';
import { ingestFree, lastBar, tradingViewActive } from './tradingview.js';

const MIN = 60_000;
const URL_BASE = 'https://ts-api.cnbc.com/harmony/app/bars';
const BLOCKED_WAITS = [15 * MIN, 60 * MIN, 6 * 60 * MIN]; // after a 403 or 429

let failures = 0;
let blocked = 0;
let nextTryAt = 0;
let lastError = null;
let polling = false;

const etFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York', hourCycle: 'h23',
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
});
/** Epoch ms -> "YYYYMMDDHHMMSS" in New York time, as the source expects. */
export const etStamp = (ms) => etFormat.format(ms).replace(/\D/g, '');

/**
 * Turn one answer into { contract, bars }. Throws if anything looks wrong.
 * The minute still in progress is left out: only finished bars are used.
 */
export function parseBars(json, root, now = Date.now()) {
  const contract = String(json?.barData?.symbol || '');
  if (!new RegExp(`^${root}[HMUZ]\\d{2}$`).test(contract)) throw new Error('unexpected contract in the answer');
  const rows = json.barData.priceBars;
  if (!Array.isArray(rows)) throw new Error('no bars in the answer');
  const { tickSize } = contractSpec(root);
  const byTime = new Map();
  for (const r of rows) {
    const t = Number(r.tradeTimeinMills);
    const [open, high, low, close] = [r.open, r.high, r.low, r.close].map(Number);
    if (!Number.isInteger(t) || t % MIN !== 0) throw new Error('bad bar time');
    if (t + MIN > now) continue; // not finished yet
    if (![open, high, low, close].every((p) => p > 0 && onTick(p, tickSize))) throw new Error('price is off the tick');
    if (high < Math.max(open, close) || low > Math.min(open, close)) throw new Error('impossible bar');
    byTime.set(t, { t, open, high, low, close, volume: Math.max(0, Number(r.volume) || 0) });
  }
  return { contract, bars: [...byTime.values()].sort((a, b) => a.t - b.t) };
}

async function fetchRoot({ root, code, symbols }, now) {
  // Ask from just before the newest bar we have, or for the full history.
  const last = lastBar(symbols[0])?.t;
  const from = Math.max(last ? last - 5 * MIN : 0, now - FREE_FEED.backfillMs);
  const url = `${URL_BASE}/${code}/1M/${etStamp(from)}/${etStamp(now + 2 * MIN)}/adjusted/EST5EDT.json`;
  const res = await fetch(url, { headers: { 'User-Agent': INGESTION.userAgent }, signal: AbortSignal.timeout(FREE_FEED.timeoutMs) });
  if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
  const { contract, bars } = parseBars(await res.json(), root, Date.now());
  // After a change of contract month, only bars newer than the old ones count.
  const known = getMeta(`feedContract:${root}`);
  const usable = known && known !== contract ? bars.filter((b) => b.t > (last || 0)) : bars;
  return { root, symbols, contract, bars: usable };
}

/** One round: both indexes together, or nothing. */
export async function pollOnce(now = Date.now()) {
  if (polling || now < nextTryAt || tradingViewActive(now)) return false;
  // When futures are closed there is nothing new, unless we have no history yet.
  const haveHistory = FREE_FEED.roots.every((r) => lastBar(r.symbols[0]));
  if (haveHistory && !futuresSession(new Date(now), '17:00').open) return false;
  polling = true;
  try {
    const batches = await Promise.all(FREE_FEED.roots.map((r) => fetchRoot(r, now)));
    if (failures) audit('data', 'Free price feed is working again.', {}, 'feed');
    failures = 0; blocked = 0; nextTryAt = 0; lastError = null;
    ingestFree(batches);
    return true;
  } catch (e) {
    failures += 1;
    lastError = e.message;
    if (failures === 1) audit('data', `Free price feed problem: ${e.message}. Trying again; new trades stop if it lasts.`, {}, 'feed');
    if (e.status === 403 || e.status === 429) {
      nextTryAt = Date.now() + BLOCKED_WAITS[Math.min(blocked, BLOCKED_WAITS.length - 1)];
      blocked += 1;
    } else if (failures >= 5) nextTryAt = Date.now() + 5 * MIN;
    return false;
  } finally { polling = false; }
}

export const freeFeedStatus = () => ({
  enabled: FREE_FEED.enabled, failures, lastError, nextTryAt: nextTryAt > Date.now() ? new Date(nextTryAt).toISOString() : null,
});

/** Fetch now, then once a minute just after each minute ends. */
export async function startFreeFeed() {
  if (!FREE_FEED.enabled) return;
  const schedule = () => {
    const now = Date.now();
    const at = Math.floor(now / MIN) * MIN + FREE_FEED.pollSecond * 1000;
    setTimeout(async () => {
      try { await pollOnce(); } catch (e) { console.error('Free feed failed:', e.message); }
      schedule();
    }, (at > now ? at : at + MIN) - now);
  };
  try { await pollOnce(); } catch (e) { console.error('Free feed failed:', e.message); }
  schedule();
}
