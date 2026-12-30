// =============================================================================
//  routes/data.js — what can be traded, and the bars behind it.
// =============================================================================
import { Router } from 'express';
import { getOHLCV } from '../services/dataService.js';
import { requireAdmin } from '../services/admin.js';
import { TRADEABLE } from '../services/contracts.js';
import { PRIMARY_FOCUS, TRADINGVIEW } from '../config.js';

export const dataRouter = Router();

/** GET /api/universe — the four contracts and the timeframes on offer. */
dataRouter.get('/universe', (_req, res) => {
  res.json({
    universe: TRADEABLE, focus: PRIMARY_FOCUS,
    timeframes: Object.keys(TRADINGVIEW.timeframes), defaultTimeframe: TRADINGVIEW.defaultTimeframe,
  });
});

/** GET /api/ohlcv?symbol=MNQ&timeframe=5m — finished bars (admin only). */
dataRouter.get('/ohlcv', requireAdmin, async (req, res, next) => {
  try {
    const symbol = String(req.query.symbol || PRIMARY_FOCUS).toUpperCase();
    res.json(await getOHLCV(symbol, String(req.query.timeframe || TRADINGVIEW.defaultTimeframe)));
  } catch (e) { next(e); }
});
