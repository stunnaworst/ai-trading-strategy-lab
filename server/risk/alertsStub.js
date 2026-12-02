// =============================================================================
//  alertsStub.js — PHASE 2/3 ALERT INTERFACE (STUB — intentionally a no-op).
//
//  This defines the shape of the alerting integration (e.g. Telegram) WITHOUT
//  implementing it. Phase 1 must not send external messages. When Phase 2
//  arrives, implement sendTelegram() reading TELEGRAM_BOT_TOKEN from the backend
//  env (see secretsHelper.js) and route notifyStub() events to it.
// =============================================================================

/**
 * No-op notifier. Logs intent to the console only (never sends anything).
 * @param {string} event  e.g. 'position_opened', 'kill_switch', 'daily_loss_limit'
 * @param {object} payload
 */
export function notifyStub(event, payload) {
  // TODO(Phase 2): route to sendTelegram()/email once keys are configured.
  if (process.env.NODE_ENV === 'development') {
    // eslint-disable-next-line no-console
    console.log(`[alert-stub] ${event}`, payload?.symbol || '');
  }
}

/* TODO(Phase 2) — reference interface, do not call in Phase 1:
async function sendTelegram(text) {
  const token = requireSecret('TELEGRAM_BOT_TOKEN');
  const chatId = requireSecret('TELEGRAM_CHAT_ID');
  await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: chatId, text }),
  });
}
*/
