// =============================================================================
//  newsGuardAgent.js — wraps the news-guard gate (services/newsGuard.js) as an
//  agent.
//
//  Per tick it reads the news-guard block from the watch snapshot and publishes
//  the current no-trade-window state. When new entries are blocked (inside a
//  window) it raises an 'alert' so the blocked state is loud on the bus.
//
//  IMPORTANT — INFORM-ONLY SCOPE: the REAL gate still lives server-side in
//  newsGuard.js / propRules.js (the watch loop enforces flattening). THIS agent
//  only reports that state onto the bus + blackboard; it does NOT gate, trade or
//  mutate any risk state itself.
//
//  HONESTY: the calendar basis is labelled REAL (Forex Factory) when the feed is
//  reachable, else ILLUSTRATIVE/APPROXIMATE recurring windows. Fail-closed. Not
//  financial advice.
// =============================================================================
import { defineAgent } from './defineAgent.js';

const ID = 'NewsGuardAgent';

export const newsGuardAgent = defineAgent({
  id: ID,
  topic: 'news-guard',

  observe({ snapshot }) {
    const ng = snapshot?.newsGuard;
    if (!ng) {
      // No guard snapshot → fail-closed: say so, don't imply "all clear".
      return {
        summary: 'News-guard state unavailable this tick — treat as caution (fail-closed).',
        payload: { available: false },
        dataSource: 'na',
        label: 'News-guard UNAVAILABLE — fail-closed. Inform-only.',
      };
    }

    const blocked = !!ng.blockNewEntries;
    const basisReal = !!ng.calendarIsReal;
    const win = ng.window ? `${ng.window.startET}–${ng.window.endET} ET` : '(no window)';

    return {
      alert: blocked,
      summary: blocked
        ? `No-trade window ACTIVE ${win} — new demo entries blocked, open positions flat.`
        : `Outside the news window ${win} — new demo entries allowed.`,
      payload: {
        tradeAllowed: ng.tradeAllowed,
        blockNewEntries: blocked,
        flattenRequired: ng.flattenRequired,
        inWindow: ng.inWindow,
        window: ng.window || null,
        calendarSource: ng.calendarSource,
        calendarIsReal: basisReal,
      },
      dataSource: basisReal ? 'real' : 'illustrative',
      label: basisReal
        ? 'News-guard basis: REAL (Forex Factory red-folder).'
        : 'News-guard basis: ILLUSTRATIVE/APPROXIMATE recurring windows (no live feed).',
    };
  },
});
