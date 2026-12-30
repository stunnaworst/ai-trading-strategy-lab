// =============================================================================
//  relationshipAgent.js — wraps the cross-input relationship layer as an agent:
//    - crossInputMonitor.buildCrossInputWatchlist (seeded watchlist for NQ), and
//    - interactionLearner.learnedInteractions (the MEASURED agreement rates).
//
//  Per tick it publishes a labelled 'finding' summarising the learning status
//  (how many pairs are WARMING_UP vs measured, and from how many real
//  observations), and patches the blackboard. It then REACTS (inform-only) to the
//  BreadthAgent's finding: does the current breadth read agree or conflict with
//  the hand-seeded NQ priors? — annotating the shared state, never acting.
//
//  HONESTY: the seeded relationships are ILLUSTRATIVE priors (human domain
//  knowledge). Measured rates use real observations only. Inform-only.
// =============================================================================
import { defineAgent, findRecent } from './defineAgent.js';
import { learnedInteractions } from '../interactionLearner.js';
import { buildCrossInputWatchlist } from '../crossInputMonitor.js';
import { getDrivers } from '../relationshipGraph.js';

const ID = 'RelationshipAgent';

export const relationshipAgent = defineAgent({
  id: ID,
  topic: 'relationships',

  observe({ snapshot }) {
    const learned = safe(() => learnedInteractions(), null);
    const watch = safe(
      () => buildCrossInputWatchlist({ focus: 'NQ', newsGuard: snapshot?.newsGuard }),
      null,
    );

    if (!learned) return null;

    return {
      summary: `Relationships: ${learned.status}. `
        + `${learned.pairsMeasured} pair(s) measured, ${learned.pairsWarmingUp} warming up `
        + `(${learned.realObservations} real observations). `
        + `NQ watchlist: ${watch?.counts?.watched ?? 0} instrument(s).`,
      payload: {
        status: learned.status,
        pairsMeasured: learned.pairsMeasured,
        pairsWarmingUp: learned.pairsWarmingUp,
        totalObservations: learned.totalObservations,
        realObservations: learned.realObservations,
        minObservationDays: learned.minObservationDays,
        watchlistCount: watch?.counts?.watched ?? 0,
      },
      dataSource: learned.pairsMeasured ? 'real' : 'illustrative',
      label: 'Priors are ILLUSTRATIVE. Measured rates use real observations only.',
    };
  },

  // Inform-only: compare the breadth read to the seeded NQ priors.
  react({ recent }) {
    const breadthMsg = findRecent(recent, { fromAgent: 'BreadthAgent', type: 'finding' });
    const bias = breadthMsg?.payload?.bias;
    if (!bias || bias === 'neutral') return null;

    // Seeded expectation: broad risk-ON breadth tends to coincide with NQ
    // strength (positive drivers). This is an ILLUSTRATIVE prior, NOT measured.
    const drivers = safe(() => getDrivers('NQ'), []);
    const positiveDrivers = drivers.filter((d) => d.direction === 'positive').length;
    const consistent = bias === 'bullish'; // bullish breadth ~ risk-on ~ NQ up (prior)

    return {
      summary: `NQ and ES are ${bias === 'bullish' ? 'both up' : 'both down'}; my seeded NQ priors (${positiveDrivers} positive `
        + `driver prior(s)) ${consistent ? 'AGREE' : 'CONTRADICT'} with that direction.`,
      payload: { breadthBias: bias, priorRelation: consistent ? 'agree' : 'contradict', positiveDrivers },
      dataSource: 'illustrative',
      label: 'Illustrative prior against current prices. Not a measured correlation, not a signal.',
    };
  },
});

function safe(fn, fallback) { try { return fn(); } catch { return fallback; } }
