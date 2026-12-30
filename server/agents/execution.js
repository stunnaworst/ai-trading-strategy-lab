// =============================================================================
//  Agent — Trade Execution & Monitoring (DEMO)
//  Only PREPARES a plan for the top-ranked strategy. An order is created after
//  the admin approves it, when every check runs again (services/demoTrading.js).
// =============================================================================
import { canTrade, sizePosition } from '../risk/riskManager.js';
import { riskBudget, contractRoom } from '../risk/propRules.js';

export const meta = { id: 'execution', name: 'Trade Execution & Monitoring', emoji: '🚦' };

export function run(ctx) {
  const top = ctx.ranking?.[0];
  const cand = ctx.candidates?.find((c) => c.id === top?.id);
  const price = ctx.indicators?.latest?.price;
  const atrValue = ctx.indicators?.atrValue;
  const gate = canTrade();

  let plan = null;
  if (cand && price && atrValue) {
    plan = {
      strategy: top.name, side: 'long (demo)',
      ...sizePosition({
        symbol: ctx.symbol, entryPrice: price, atrValue, tier: cand.confluence?.tier || 'none',
        allowedRisk: riskBudget().allowedRisk, maxContracts: contractRoom(ctx.symbol),
      }),
    };
  }

  const planText = !plan ? ''
    : plan.qty > 0
      ? `It would buy ${plan.qty} ${ctx.symbol} near ${plan.entry}, risking $${plan.riskAmount}, stop ${plan.stop}, target ${plan.takeProfit}. `
      : 'Its size works out to 0 contracts right now, so it cannot be traded. ';
  return {
    ...meta,
    status: 'done',
    inputs: { topStrategy: top?.name || null },
    outputs: { plan, riskReady: gate.ok, note: 'DEMO only. Needs approval.' },
    reasoning: `Prepared a demo plan for ${top?.name || 'no strategy'}. ${planText}Nothing opens without approval. ${gate.ok ? 'Risk engine ready.' : gate.reason}`,
  };
}
