// =============================================================================
//  tradeify.js — what a real Tradeify connection would involve. Text only.
//
//  *** NOT CONNECTED. *** No credentials, no network calls, no orders. The rules
//  themselves are in services/accounts.js and enforced by risk/propRules.js.
// =============================================================================
/** Accurate description of HOW a NinjaTrader↔Tradeify link would work later. */
export const CONNECTION_REALITY = {
  connected: false,
  platform: 'NinjaTrader 8 (Windows desktop) → Tradovate (broker link)',
  points: [
    'The Lab runs on a Linux cloud VM; NinjaTrader 8 is a Windows desktop app, so the Lab cannot drive NinjaTrader directly from here.',
    'Tradeify accounts link to NinjaTrader only through Tradovate. The Tradovate API is available on FUNDED accounts only — NOT during the evaluation / sim-funded phase.',
    'During a challenge, automation must use NinjaTrader ATI (local OIF files in Documents\\NinjaTrader 8\\incoming) or a webhook relay (CrossTrade / PitBridge). NinjaTrader 8 has no native REST API.',
    'ATI/OIF is fire-and-forget with NO built-in prop-rule checks — the Lab therefore enforces the prop rules itself (demo) BEFORE any order text is produced.',
    'A later phase would run a tiny bridge on the user\'s Windows PC that polls a Lab signal endpoint and writes the OIF files locally. None of this is built: the Lab cannot send real orders.',
  ],
};
