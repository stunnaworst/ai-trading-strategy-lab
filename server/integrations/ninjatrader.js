// =============================================================================
//  ninjatrader.js — NinjaTrader ATI / OIF order preview (DRY-RUN ONLY) (D11).
//
//  *** NOTHING HERE PLACES A REAL ORDER. ***  This module only FORMATS what an
//  order would look like in NinjaTrader's ATI "OIF" (Order Instruction File)
//  format and returns it as text for a labelled DRY-RUN preview. The Lab runs on
//  a Linux cloud VM; NinjaTrader 8 is a Windows desktop app, so the Lab cannot
//  drive it from here. A later phase would use a tiny bridge on the user's
//  Windows PC that polls a Lab signal endpoint and writes these OIF files into
//  `Documents\NinjaTrader 8\incoming\` (or a webhook relay such as CrossTrade /
//  PitBridge). See README for the full reality.
//
//  FRONT-MONTH CONTRACT RESOLVER (per user requirement): NQ / MNQ are QUARTERLY
//  futures (Mar, Jun, Sep, Dec → CME month codes H, M, U, Z). If an OIF names a
//  STALE or EXPIRED contract, NinjaTrader routes it to a market that will not
//  fill, so we ALWAYS resolve and use the CURRENT front-month contract and show
//  it (plus the roll caveat) in every preview and in the Accounts UI.
// =============================================================================

// CME quarterly month → code. Index is 0-based month (Jan=0).
const MONTH_CODE = { 2: 'H', 5: 'M', 8: 'U', 11: 'Z' }; // Mar, Jun, Sep, Dec
const QUARTER_MONTHS = [2, 5, 8, 11];

/** The Nth weekday (0=Sun) of a given month/year, e.g. 3rd Friday. */
function nthWeekday(year, month, weekday, n) {
  const first = new Date(Date.UTC(year, month, 1));
  const shift = (weekday - first.getUTCDay() + 7) % 7;
  return new Date(Date.UTC(year, month, 1 + shift + (n - 1) * 7));
}

/**
 * Resolve the current FRONT-MONTH quarterly contract for NQ/MNQ at a date.
 *
 * Expiry is the 3rd Friday of the contract month. Liquidity rolls to the next
 * quarter ~8 calendar days before expiry (the Thursday before the 3rd Friday,
 * i.e. CME's "roll date"). We pick the nearest quarter whose roll date is still
 * in the future, so the returned contract is the one actually trading volume.
 *
 * @param {'NQ'|'MNQ'} root
 * @param {Date} [now]
 */
export function resolveFrontMonth(root = 'NQ', now = new Date()) {
  // Build candidate quarters for this year and next, then choose the first whose
  // roll date has not yet passed.
  const candidates = [];
  for (const yr of [now.getUTCFullYear(), now.getUTCFullYear() + 1]) {
    for (const m of QUARTER_MONTHS) {
      const thirdFriday = nthWeekday(yr, m, 5, 3);          // 5 = Friday
      const rollDate = new Date(thirdFriday.getTime() - 8 * 24 * 3600 * 1000);
      candidates.push({ yr, m, thirdFriday, rollDate });
    }
  }
  candidates.sort((a, b) => a.thirdFriday - b.thirdFriday);
  const front = candidates.find((c) => c.rollDate > now) || candidates[candidates.length - 1];

  const yy = String(front.yr).slice(-2);
  const mm = String(front.m + 1).padStart(2, '0');
  const code = MONTH_CODE[front.m];
  // NinjaTrader instrument name format is "NQ MM-YY" (e.g. "NQ 03-26").
  const ninjaSymbol = `${root} ${mm}-${yy}`;
  // Common exchange/display code e.g. NQH6 (single-digit yr) or NQH26.
  const shortCode = `${root}${code}${yy}`;

  const fmt = (d) => d.toISOString().slice(0, 10);
  const daysToRoll = Math.ceil((front.rollDate - now) / (24 * 3600 * 1000));

  return {
    root,
    ninjaSymbol,                 // what goes in the OIF
    shortCode,                   // e.g. NQH26
    monthCode: code,             // H/M/U/Z
    contractMonth: `${front.yr}-${mm}`,
    expiry: fmt(front.thirdFriday),
    rollDate: fmt(front.rollDate),
    daysToRoll,
    resolvedAt: now.toISOString(),
    caveat: `Front-month ${root} resolved as "${ninjaSymbol}" (${shortCode}); expires ${fmt(front.thirdFriday)}, `
      + `rolls ~${fmt(front.rollDate)} (${daysToRoll} day(s) away). ALWAYS confirm the active contract before sending — `
      + 'a stale/expired code will not fill. NQ/MNQ roll quarterly (Mar/Jun/Sep/Dec).',
  };
}

/** Map a Lab symbol to a futures root. Equity symbols fall back to MNQ (proxy). */
export function rootForSymbol(symbol) {
  const up = String(symbol || '').toUpperCase();
  if (up === 'NQ' || up === 'MNQ') return up;
  if (up === 'QQQ') return 'MNQ'; // micro proxy for the ETF in a futures preview
  return 'MNQ';
}

/**
 * Build a DRY-RUN OIF preview for a strategy/position.
 * @param {object} o {symbol, side, qty, orderType, limitPrice, stopPrice, account, strategyName}
 */
export function buildOifPreview(o = {}) {
  const root = rootForSymbol(o.symbol);
  const contract = resolveFrontMonth(root);
  const account = o.account || 'APEX-SIM (not connected)';
  const action = (o.side || 'long') === 'short' ? 'SELL' : 'BUY';
  const qty = o.qty || 1;
  const orderType = (o.orderType || 'MARKET').toUpperCase();
  const limit = o.limitPrice != null ? o.limitPrice : '';
  const stop = o.stopPrice != null ? o.stopPrice : '';
  const tif = o.tif || 'DAY';
  const stratTag = o.strategyName ? `LAB:${o.strategyName}` : 'LAB';

  // ATI OIF: COMMAND;ACCOUNT;INSTRUMENT;ACTION;QTY;ORDERTYPE;LIMIT;STOP;TIF;OCO;ORDERID;STRATEGY;STRATEGYID
  const place = `PLACE;${account};${contract.ninjaSymbol};${action};${qty};${orderType};${limit};${stop};${tif};;;${stratTag};`;
  const closePos = `CLOSEPOSITION;${account};${contract.ninjaSymbol}`;
  const flatten = 'FLATTENEVERYTHING';

  const oifText = [
    `# DRY-RUN — NOT SENT. NinjaTrader ATI OIF for ${contract.ninjaSymbol} (${contract.shortCode})`,
    `# Resolved front-month contract — ${contract.caveat}`,
    `# File would be written to: Documents\\NinjaTrader 8\\incoming\\oif.txt`,
    '',
    '# ENTRY (market buy, sized by the Lab risk engine):',
    place,
    '',
    '# EXIT this position:',
    closePos,
    '',
    '# EMERGENCY flatten all (e.g. the 4:45 PM ET prop flatten):',
    flatten,
    '',
  ].join('\n');

  return {
    dryRun: true,
    contract,
    account,
    commands: { place, closePosition: closePos, flattenEverything: flatten },
    oifText,
    note: 'DRY-RUN preview only. No OIF file is written and no order is routed. '
      + 'NinjaTrader is not connected (Windows-only; Tradovate broker link available on funded accounts only).',
  };
}
