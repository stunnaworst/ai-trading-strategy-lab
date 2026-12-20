// =============================================================================
//  breadthAgent.js — wraps the DEMO market-breadth proxy (services/internals.js)
//  as an ecosystem agent.
//
//  Per tick it reads the breadth block the watch loop already computed (so we
//  don't re-run the proxy), publishes a labelled 'finding' with the current
//  $ADD/$VOLD/$TICK proxy read + bias, and patches the blackboard. It then
//  REACTS (inform-only) by comparing its bias to the macro tilt already on the
//  board, noting agreement/divergence.
//
//  HONESTY: the breadth proxy is a DEMO proxy over SYNTHETIC futures bars (no
//  real internals feed). Every message it emits is tagged dataSource:'synthetic'
//  and labelled as a demo proxy — it must never read as live NYSE/NASDAQ
//  internals. Inform-only; not financial advice.
// =============================================================================
import { defineAgent, findRecent } from './defineAgent.js';

const ID = 'BreadthAgent';

export const breadthAgent = defineAgent({
  id: ID,
  topic: 'breadth',

  observe({ snapshot }) {
    const b = snapshot?.breadth;
    if (!b) return null;

    // The proxy runs on synthetic bars → tag synthetic. ('real-proxy' would only
    // appear once a real feed is wired; we map it honestly either way.)
    const dataSource = b.dataSource === 'real-proxy' ? 'real' : 'synthetic';
    const bias = (b.bias || 'neutral').toUpperCase();

    return {
      summary: `Breadth bias ${bias} — $ADD ${fmt(b.addProxy)}, $VOLD ${fmt(b.voldProxyM)}M, `
        + `$TICK ${fmt(b.tickProxy)} (${b.confirming ? 'confirming' : 'not confirming'}).`,
      payload: {
        bias: b.bias,
        label: b.label,
        addProxy: b.addProxy,
        voldProxyM: b.voldProxyM,
        tickProxy: b.tickProxy,
        confirming: b.confirming,
      },
      dataSource,
      label: 'DEMO breadth proxy (SYNTHETIC) — not a live internals feed.',
    };
  },

  // Inform-only: does the breadth read agree with the macro tilt on the board?
  react({ snapshot, recent }, finding) {
    const macroMsg = findRecent(recent, { fromAgent: 'MacroAgent', type: 'finding' });
    const tilt = snapshot?.macro?.riskTilt ?? macroMsg?.payload?.riskTilt ?? 'unknown';
    const bias = finding?.payload?.bias || 'neutral';

    // With no real feed, macro tilt is usually 'unknown' → say so honestly.
    if (tilt === 'unknown' || tilt == null) {
      return {
        summary: `Breadth is ${bias.toUpperCase()}, but macro tilt is UNKNOWN (no real `
          + `feed) — cannot cross-confirm yet.`,
        payload: { breadthBias: bias, macroTilt: tilt, relation: 'uncomparable' },
        dataSource: 'synthetic',
        label: 'DEMO annotation — breadth is synthetic, macro unavailable. Inform-only.',
      };
    }

    const agree = (bias === 'bullish' && tilt === 'risk-on')
      || (bias === 'bearish' && tilt === 'risk-off');
    return {
      summary: `Breadth (${bias}) ${agree ? 'AGREES with' : 'DIVERGES from'} macro tilt (${tilt}).`,
      payload: { breadthBias: bias, macroTilt: tilt, relation: agree ? 'agree' : 'diverge' },
      dataSource: 'synthetic',
      label: 'DEMO annotation (SYNTHETIC breadth) — inform-only, not a signal.',
    };
  },
});

function fmt(v) { return v == null ? '—' : Math.round(v); }
