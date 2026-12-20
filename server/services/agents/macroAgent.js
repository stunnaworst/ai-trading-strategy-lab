// =============================================================================
//  macroAgent.js — wraps the macro context (services/macro.js) as an agent.
//
//  Per tick it reads the macro block from the watch snapshot and publishes a
//  labelled 'finding' with the risk tilt + mega-cap/cross-asset availability and
//  the next high-impact econ window. If a high-impact window is within 30 min it
//  ALSO raises an 'alert'.
//
//  HONESTY: no real market-data feed is wired, so cross-asset & mega-cap readings
//  are UNAVAILABLE and the risk tilt is UNKNOWN — we never invent a tilt. The econ
//  calendar is the built-in APPROXIMATE recurring calendar (ILLUSTRATIVE), not a
//  live red-folder feed. Inform-only; not financial advice.
// =============================================================================
import { defineAgent } from './defineAgent.js';

const ID = 'MacroAgent';

export const macroAgent = defineAgent({
  id: ID,
  topic: 'macro',

  observe({ snapshot }) {
    const m = snapshot?.macro;
    if (!m) return null;

    const tilt = (m.riskTilt || 'unknown').toUpperCase();
    const next = m.nextHighImpact;
    const nextStr = next ? `${next.label} in ~${next.minutesAway} min (ET)` : 'none imminent';

    // anyRealData is false in Phase 1 → the whole macro read is illustrative.
    const dataSource = m.anyRealData ? 'real' : 'illustrative';

    const windowSoon = !!(next && next.minutesAway != null && next.minutesAway <= 30);

    return {
      // A near econ window is the one thing worth escalating to an 'alert'.
      alert: windowSoon,
      summary: windowSoon
        ? `High-impact econ window approaching: ${nextStr}. Risk tilt ${tilt}.`
        : `Risk tilt ${tilt} (no real feed). Next high-impact window: ${nextStr}.`,
      payload: {
        riskTilt: m.riskTilt,
        anyRealData: m.anyRealData,
        avgMegaCapMovePct: m.avgMegaCapMovePct,
        flaggedNqMovers: m.flaggedNqMovers || [],
        nextHighImpact: next || null,
      },
      dataSource,
      label: m.anyRealData
        ? 'Macro read (REAL data present).'
        : 'Macro read ILLUSTRATIVE — no real feed; risk tilt UNKNOWN, recurring calendar only.',
    };
  },
});
