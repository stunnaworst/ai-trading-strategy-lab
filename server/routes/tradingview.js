// =============================================================================
//  routes/tradingview.js — price feed status, and the optional TradingView webhook.
//
//    POST /api/tradingview/webhook  TradingView posts bars here (key required)
//    GET  /api/tradingview/status   feed health; prices only for the admin,
//                                   because exchange prices may not be
//                                   republished to the public
//    GET  /api/tradingview/setup    admin only: webhook URL + ready-made script
// =============================================================================
import fs from 'node:fs';
import { Router } from 'express';
import { ingest, feedSummary } from '../services/tradingview.js';
import { freeFeedStatus } from '../services/freeFeed.js';
import { checkWebhookKey, webhookKey, isAdmin, requireAdmin } from '../services/admin.js';

export const tradingviewRouter = Router();
const SCRIPT = new URL('../../tradingview/lab-feed.pine', import.meta.url);

tradingviewRouter.post('/webhook', (req, res) => {
  let msg;
  try { msg = JSON.parse(req.body); } catch { return res.status(422).json({ error: 'Not valid JSON.' }); }
  if (!checkWebhookKey(msg?.key)) return res.status(401).json({ error: 'Wrong key.' });
  const r = ingest(msg);
  res.status(r.ok ? 200 : 422).json(r);
});

tradingviewRouter.get('/status', (req, res) => {
  res.set('Cache-Control', 'no-store').json({ ...feedSummary({ withPrices: isAdmin(req) }), free: freeFeedStatus() });
});

tradingviewRouter.get('/setup', requireAdmin, (req, res) => {
  res.set('Cache-Control', 'no-store').json({
    webhookUrl: `https://${req.headers.host}/api/tradingview/webhook`,
    script: fs.readFileSync(SCRIPT, 'utf8').replace('PASTE_KEY_HERE', webhookKey()),
  });
});
