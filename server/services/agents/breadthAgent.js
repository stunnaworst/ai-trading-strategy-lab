// =============================================================================
//  breadthAgent.js — tells the other agents whether NQ and ES agree.
//
//  It reads the block the watch loop already worked out (services/internals.js),
//  publishes it, then notes whether the macro tilt says the same. Inform-only.
// =============================================================================
import { defineAgent, findRecent } from './defineAgent.js';

export const breadthAgent = defineAgent({
  id: 'BreadthAgent',
  topic: 'breadth',

  observe({ snapshot }) {
    const b = snapshot?.breadth;
    if (!b) return null;
    const live = !!b.dataSource && b.dataSource !== 'none';
    return {
      summary: b.label,
      payload: { bias: b.bias, nq: b.nq, es: b.es, confirming: b.confirming },
      dataSource: live ? 'real' : 'na',
      label: live ? 'NQ and ES from the price feed. Not a breadth reading.' : 'No current prices.',
    };
  },

  react({ snapshot, recent }, finding) {
    if (!finding?.payload?.confirming) return null; // nothing to compare
    const macroMsg = findRecent(recent, { fromAgent: 'MacroAgent', type: 'finding' });
    const tilt = snapshot?.macro?.riskTilt ?? macroMsg?.payload?.riskTilt ?? 'unknown';
    if (!tilt || tilt === 'unknown') return null;
    const { bias } = finding.payload;
    const agree = (bias === 'bullish' && tilt === 'risk-on') || (bias === 'bearish' && tilt === 'risk-off');
    return {
      summary: `Index direction (${bias}) ${agree ? 'agrees with' : 'differs from'} the macro tilt (${tilt}).`,
      payload: { breadthBias: bias, macroTilt: tilt, relation: agree ? 'agree' : 'diverge' },
      dataSource: 'real',
      label: 'Inform-only, not a signal.',
    };
  },
});
