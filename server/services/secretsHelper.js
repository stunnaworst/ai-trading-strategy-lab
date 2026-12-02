// =============================================================================
//  secretsHelper.js — SECURE-BY-DESIGN credential access pattern.
//
//  PHASE 1 USES NO KEYS. This module exists to demonstrate the ONLY approved
//  way future phases will read secrets:
//    - Read strictly from process.env (backend only).
//    - Never import this from anything under /public.
//    - Never log, serialize, or return secret VALUES to the client.
//
//  Nothing here is wired into Phase 1 execution; it is a safe template.
// =============================================================================

/**
 * Read a required secret from the backend environment. Throws if missing so a
 * misconfiguration fails fast instead of silently trading with no auth.
 * @param {string} name env var name, e.g. 'KRAKEN_API_KEY'
 */
export function requireSecret(name) {
  const v = process.env[name];
  if (!v) {
    throw new Error(`Missing required secret "${name}". Set it in the backend .env (never in frontend code).`);
  }
  return v;
}

/** Non-throwing variant for optional secrets. */
export function getSecret(name, fallback = null) {
  return process.env[name] ?? fallback;
}

/**
 * Report WHICH integrations are configured — returns booleans ONLY, never the
 * values. Safe to send to the client (used by the Modes panel in later phases).
 */
export function integrationStatus() {
  return {
    alpacaPaper: Boolean(process.env.ALPACA_PAPER_KEY_ID && process.env.ALPACA_PAPER_SECRET),
    binanceTestnet: Boolean(process.env.BINANCE_TESTNET_KEY && process.env.BINANCE_TESTNET_SECRET),
    krakenLive: Boolean(process.env.KRAKEN_API_KEY && process.env.KRAKEN_API_SECRET),
    telegram: Boolean(process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_CHAT_ID),
  };
}
