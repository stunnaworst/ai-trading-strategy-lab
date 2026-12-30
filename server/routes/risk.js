// =============================================================================
//  routes/risk.js — Risk state + KILL SWITCH + re-arm.
//  Both writes are admin-only (guardWrites in services/admin.js).
// =============================================================================
import { Router } from 'express';
import { riskState, killSwitch, rearm, sizePosition } from '../risk/riskManager.js';
import { riskBudget, contractRoom, ruleConfig } from '../risk/propRules.js';
import { TRADEABLE } from '../services/contracts.js';
import { getOHLCV } from '../services/dataService.js';
import { atr } from '../services/indicators.js';
import { config, TRADINGVIEW } from '../config.js';
import { cancelPending } from '../services/demoTrading.js';
import { integrationStatus } from '../services/secretsHelper.js';

export const riskRouter = Router();

/** GET /api/risk — current risk controls state. */
riskRouter.get('/', (_req, res) => {
  res.json(riskState());
});

/**
 * GET /api/risk/sizing — what the size works out to right now for each contract,
 * from the current 5-minute range and the active account's rules. No prices.
 */
riskRouter.get('/sizing', async (_req, res, next) => {
  try {
    const budget = riskBudget();
    const rules = ruleConfig();
    const contracts = await Promise.all(TRADEABLE.map(async (c) => {
      const { bars } = await getOHLCV(c.symbol, TRADINGVIEW.defaultTimeframe);
      const atrValue = bars.length ? atr(bars, 14).at(-1) : null;
      const base = { symbol: c.symbol, pointValue: c.pointValue, fee: c.fee, max: c.micro ? rules.maxMicros : rules.maxMinis };
      if (!atrValue) return { ...base, ready: false };
      const size = (tier) => sizePosition({
        symbol: c.symbol, entryPrice: bars.at(-1).close, atrValue, tier,
        allowedRisk: budget.allowedRisk, maxContracts: contractRoom(c.symbol),
      });
      const [full, half] = [size('full'), size('half')];
      return {
        ...base, ready: true, stopPoints: full.stopDistance, riskPerContract: full.riskPerContract,
        full: { qty: full.qty, risk: full.riskAmount }, half: { qty: half.qty, risk: half.riskAmount },
      };
    }));
    res.set('Cache-Control', 'no-store').json({
      budget, contracts, timeframe: TRADINGVIEW.defaultTimeframe,
      dailyLossLimit: rules.dailyLossLimit, maxDrawdown: rules.maxDrawdown, maxLosses: config.risk.maxLossesPerDay,
      dailyPct: Math.round(config.risk.propRiskFraction * 100), drawdownPct: Math.round(config.risk.drawdownRiskFraction * 100),
    });
  } catch (e) { next(e); }
});

/** POST /api/risk/kill — cancel waiting orders, close demo trades, stop entries. */
riskRouter.post('/kill', (_req, res) => {
  cancelPending('kill switch');
  const r = killSwitch('admin');
  res.json({ ...r, risk: riskState() });
});

/** POST /api/risk/reset — clear the kill switch only; other halts stay. */
riskRouter.post('/reset', (_req, res) => {
  const r = rearm('admin');
  res.json({ ...r, risk: riskState() });
});

/**
 * GET /api/risk/integrations — which Phase 2/3 integrations are configured.
 * Returns BOOLEANS ONLY (never secret values). All false in Phase 1.
 */
riskRouter.get('/integrations', (_req, res) => {
  res.json(integrationStatus());
});
