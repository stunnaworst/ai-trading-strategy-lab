// =============================================================================
//  routes/data.js — Market data endpoints.
// =============================================================================
import { Router } from 'express';
import { getOHLCV } from '../services/dataService.js';
import { UNIVERSE, PRIMARY_FOCUS } from '../config.js';

export const dataRouter = Router();

/** GET /api/universe — the instruments available in Phase 1. */
dataRouter.get('/universe', (_req, res) => {
  res.json({ universe: UNIVERSE, focus: PRIMARY_FOCUS }); // focus = UI default
});

/** GET /api/ohlcv?symbol=AAPL&timeframe=daily — raw OHLCV with dataSource label. */
dataRouter.get('/ohlcv', async (req, res) => {
  const symbol = String(req.query.symbol || 'MNQ').toUpperCase();
  const timeframe = req.query.timeframe === 'hourly' ? 'hourly' : 'daily';
  try {
    const payload = await getOHLCV(symbol, timeframe);
    res.json(payload);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});
