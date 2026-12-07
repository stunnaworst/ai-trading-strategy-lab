// =============================================================================
//  tradeify.js — Tradeify connection reality + rule summary (D11). CONFIG ONLY.
//
//  *** NOT CONNECTED. *** This module holds NO credentials and makes NO network
//  calls to Tradeify. It documents the connection options/constraints and
//  returns the rule summary the UI shows. The actual rule ENFORCEMENT lives in
//  risk/propRules.js (demo-enforced). Numbers are modelled from Tradeify's
//  published rules as of Nov 2026 — verify in the Tradeify Help Center.
// =============================================================================
import { TRADEIFY_RULES, PLANS, TIERS } from '../services/accounts.js';

/** Accurate description of HOW a NinjaTrader↔Tradeify link would work later. */
export const CONNECTION_REALITY = {
  connected: false,
  platform: 'NinjaTrader 8 (Windows desktop) → Tradovate (broker link)',
  points: [
    'The Lab runs on a Linux cloud VM; NinjaTrader 8 is a Windows desktop app, so the Lab cannot drive NinjaTrader directly from here.',
    'Tradeify accounts link to NinjaTrader only through Tradovate. The Tradovate API is available on FUNDED accounts only — NOT during the evaluation / sim-funded phase.',
    'During a challenge, automation must use NinjaTrader ATI (local OIF files in Documents\\NinjaTrader 8\\incoming) or a webhook relay (CrossTrade / PitBridge). NinjaTrader 8 has no native REST API.',
    'ATI/OIF is fire-and-forget with NO built-in prop-rule checks — the Lab therefore enforces the prop rules itself (demo) BEFORE any order text is produced.',
    'A later phase would run a tiny bridge on the user\'s Windows PC that polls a Lab signal endpoint and writes the OIF files locally. No live routing happens in Phase 1.',
  ],
};

/** Rule summary (text) for the Accounts UI. */
export function tradeifyRuleSummary() {
  return {
    firm: 'Tradeify',
    modelled: true,
    rulesAsOf: 'Nov 2026',
    verifyAt: 'Tradeify Help Center',
    rules: [
      TRADEIFY_RULES.trailingDrawdownText,
      TRADEIFY_RULES.dailyLossText,
      TRADEIFY_RULES.noHedgingText,
      TRADEIFY_RULES.tenSecondText,
      TRADEIFY_RULES.flattenText,
      TRADEIFY_RULES.minTradesText,
    ],
    plans: Object.fromEntries(Object.entries(PLANS).map(([k, v]) => [k, v.consistencyNote])),
    tiers: TIERS,
    connection: CONNECTION_REALITY,
  };
}
