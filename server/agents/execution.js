// =============================================================================
//  Agent 9 — Trade Execution & Monitoring (DEMO)
//  In Phase 1 this agent only PREPARES execution: it reports what it WOULD do
//  for the top-ranked strategy and confirms the risk engine is armed. Actual
//  demo orders are placed ONLY after explicit user approval (the Approval Gate
//  in routes/deploy.js), never automatically — honoring the approval rule.
// =============================================================================
import { canTrade, sizePosition } from '../risk/riskManager.js';

export const meta = { id: 'execution', name: 'Trade Execution & Monitoring', emoji: '🚦' };

export function run(ctx) {
  const top = ctx.ranking?.[0];
  const bt = ctx.backtests?.find((b) => b.id === top?.id);
  const price = ctx.indicators?.latest?.price;
  const atrValue = ctx.indicators?.atrValue;

  const gate = canTrade();
  let plan = null;
  if (top && price && atrValue) {
    const sizing = sizePosition({ entryPrice: price, atrValue, side: 'long' });
    plan = {
      strategy: top.name,
      symbol: ctx.symbol,
      side: 'long (demo)',
      entry: +price.toFixed(2),
      ...sizing,
    };
  }

  const reasoning =
    `Prepared a DEMO execution plan for the top-ranked strategy` +
    `${top ? ` (${top.name})` : ''}. ` +
    `${plan ? `Would buy ~${plan.qty} units of ${ctx.symbol} @ ${plan.entry}, risking ${plan.riskAmount} ` +
      `(2% of equity) with a stop at ${plan.stop} and take-profit at ${plan.takeProfit}. ` : ''}` +
    `No order is placed without explicit user approval. Risk engine: ${gate.ok ? 'armed & ready' : `BLOCKED (${gate.reason})`}.`;

  return {
    ...meta,
    status: 'done',
    inputs: { topStrategy: top?.name || null },
    outputs: { plan, riskReady: gate.ok, note: 'DEMO only — awaits approval gate.' },
    reasoning,
  };
}
