// =============================================================================
//  internals.js — do the Nasdaq-100 and the S&P 500 agree right now?
//
//  A real breadth read ($ADD, $TICK, $VOLD) needs exchange data the lab does not
//  have, so it is not shown or estimated. What the price feed gives us is NQ and
//  ES. If both are up since the session opened, they agree on up. That is all this
//  says, and that is how it is labelled.
// =============================================================================
import { sessionChangePct, feedStatus, activeSource } from './tradingview.js';

const FLAT_PCT = 0.05; // moves smaller than this count as flat

/** Direction of one index since 6:00 PM ET: up | down | flat | null (no data). */
function direction(symbol) {
  if (!feedStatus(symbol).usable) return null; // stale or closed: say nothing
  const pct = sessionChangePct(symbol);
  if (pct == null) return null;
  return Math.abs(pct) < FLAT_PCT ? 'flat' : pct > 0 ? 'up' : 'down';
}

export async function computeInternals() {
  const nq = direction('NQ');
  const es = direction('ES');
  const known = nq != null && es != null;
  const agree = known && nq === es && nq !== 'flat';
  return {
    dataSource: known ? activeSource() : 'none',
    nq, es,
    bias: agree ? (nq === 'up' ? 'bullish' : 'bearish') : 'neutral',
    confirming: agree,
    breadthLabel: !known ? 'No current NQ and ES prices to compare.'
      : agree ? `NQ and ES are both ${nq} since the session opened.`
        : `NQ is ${nq} and ES is ${es} since the session opened, so they do not agree.`,
    note: 'Compares NQ and ES only. It is not a market-breadth reading.',
    computedAt: new Date().toISOString(),
  };
}
