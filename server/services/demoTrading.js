// =============================================================================
//  demoTrading.js — DEMO live execution & monitoring (clearly simulated).
//
//  After a strategy passes the Approval Gate, deployStrategy() opens a DEMO
//  position using the REAL server-side risk engine (ATR sizing + stops). The
//  "live" feed is a transparent simulated price walk; tick() marks positions
//  to market and closes them when a stop/take-profit is hit. Everything is
//  labelled DEMO and flows through the same risk controls as real trading would.
// =============================================================================
import { state, nextId, persistDeployment } from '../store/store.js';
import { audit } from '../store/audit.js';
import {
  openDemoPosition, closeDemoPosition, markToMarket, canTrade, enforceDailyLossLimit,
} from '../risk/riskManager.js';
import { preTradeCheck, enforceRealtime } from '../risk/propRules.js';

// Deterministic-ish price walk per symbol (seeded by a counter for visible motion).
const lastPrices = new Map(); // symbol -> price
let tickSeq = 0;

/**
 * Deploy an APPROVED strategy to DEMO. The route layer enforces that approval
 * happened and logs it; here we create the deployment + open the demo position.
 */
export function deployStrategy({ strategyId, approvedBy = 'user' }) {
  const run = state.lastRun;
  if (!run) return { ok: false, error: 'No pipeline run available. Run the pipeline first.' };
  const strat = run.strategies.find((s) => s.id === strategyId);
  if (!strat) return { ok: false, error: `Strategy "${strategyId}" not found in the latest run.` };

  const gate = canTrade();
  if (!gate.ok) return { ok: false, error: `Risk engine blocked deployment: ${gate.reason}` };

  // Prop-rule pre-trade check (no-hedging + halted/soft/hard breach guard).
  const pre = preTradeCheck({ side: 'long', symbol: run.symbol });
  if (!pre.ok) return { ok: false, error: `Prop rules blocked deployment: ${pre.blocks.join(' ')}` };

  const entryPrice = run.indicators?.price;
  const atrValue = run.indicators?.atr14;
  if (!entryPrice || !atrValue) return { ok: false, error: 'Missing price/ATR from the latest run.' };

  const deployment = {
    id: nextId('dep'),
    strategyId,
    strategyName: strat.name,
    symbol: run.symbol,
    dataSource: run.dataSource,
    approvedBy,
    approvedAt: new Date().toISOString(),
    status: 'live-demo',
  };
  state.deployments.push(deployment);
  persistDeployment(deployment); // durable: survives restart
  lastPrices.set(run.symbol, entryPrice);

  const opened = openDemoPosition({
    deploymentId: deployment.id,
    symbol: run.symbol,
    entryPrice,
    atrValue,
    strategyName: strat.name,
  });
  if (!opened.ok) {
    deployment.status = 'blocked';
    persistDeployment(deployment); // durable: reflect blocked status
    return { ok: false, error: opened.error, deployment };
  }

  audit('deploy', `Strategy "${strat.name}" deployed to DEMO on ${run.symbol}`, { deploymentId: deployment.id }, approvedBy);
  return { ok: true, deployment, position: opened.position };
}

/**
 * Advance the simulated DEMO feed one step: move prices, mark to market, and
 * close any position whose stop or take-profit is touched.
 */
export function tick() {
  tickSeq++;
  const open = state.positions.filter((p) => p.status === 'open');
  const priceMap = {};

  for (const p of open) {
    let px = lastPrices.get(p.symbol) ?? p.entry;
    // Small random walk with slight upward drift so demo trades resolve visibly.
    const shock = Math.sin(tickSeq / 3 + p.symbol.length) * 0.004 + (Math.random() - 0.48) * 0.012;
    px = Math.max(0.01, px * (1 + shock));
    lastPrices.set(p.symbol, px);
    priceMap[p.symbol] = px;
  }

  markToMarket(priceMap);

  // Close on stop / take-profit.
  for (const p of open) {
    const px = priceMap[p.symbol];
    if (px == null) continue;
    if (px <= p.stop) closeDemoPosition(p.id, p.stop, 'stop-loss');
    else if (px >= p.takeProfit) closeDemoPosition(p.id, p.takeProfit, 'take-profit');
  }

  enforceDailyLossLimit();
  // Prop-rule real-time enforcement: trailing-DD HARD breach + daily-loss SOFT
  // breach, evaluated against net-liq (incl. unrealized) after mark-to-market.
  enforceRealtime();
  return {
    positions: state.positions.slice(-20),
    prices: Object.fromEntries(Object.entries(priceMap).map(([k, v]) => [k, +v.toFixed(2)])),
  };
}

export function listDeployments() {
  return state.deployments;
}
