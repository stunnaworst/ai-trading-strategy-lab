// =============================================================================
//  index.js — Express application entry point.
//
//  Demo only: serves the page from /public and the JSON API from /api. Prices
//  come from a free futures feed (services/freeFeed.js), and the agent approves
//  demo trades on them (services/autopilot.js).
//  Every other write needs the admin sign-in. Binds 127.0.0.1 (nginx in front).
// =============================================================================
import express from 'express';
import fs from 'node:fs';
import { config, PUBLIC_DIR, CACHE_DIR, UPLOAD_DIR } from './config.js';
import { apiRouter } from './routes/index.js';
import { audit } from './store/audit.js';
import { startWatchLoop } from './services/watchLoop.js';
import { startIngestionEngine } from './services/ingestionEngine.js';
import { ensureDemoAccount } from './services/accounts.js';
import { guardWrites } from './services/admin.js';
import { onBars, onContractChange } from './services/tradingview.js';
import { startFreeFeed } from './services/freeFeed.js';
import { onNewBars } from './services/autopilot.js';
import { handleBars, handleContractChange, housekeeping } from './services/demoTrading.js';
import { resetPractice } from './risk/propRules.js';
import { allEdges } from './services/relationshipGraph.js';
import { seedRelationshipEdges, getMeta, setMeta } from './store/db.js';

// Ensure runtime data directories exist.
for (const dir of [CACHE_DIR, UPLOAD_DIR]) fs.mkdirSync(dir, { recursive: true });

const app = express();
app.disable('x-powered-by');
// TradingView may send JSON as plain text, so its route reads the raw body.
app.use('/api/tradingview/webhook', express.text({ type: () => true, limit: '64kb' }));
app.use(express.json({ limit: '1mb' }));

// Lightweight request log to the audit trail for key actions is handled in
// services; here we keep a minimal console log in dev only.
if (config.env === 'development') {
  app.use((req, _res, next) => { console.log(`${req.method} ${req.url}`); next(); });
}

// API first.
app.use('/api', guardWrites, apiRouter); // visitors can read; only the admin can change things

// Static frontend (no-cache HTML handled by nginx in prod; fine locally).
app.use(express.static(PUBLIC_DIR, { extensions: ['html'] }));

// SPA-ish fallback to index.html for any non-API GET.
app.get('*', (req, res, next) => {
  if (req.path.startsWith('/api/')) return next();
  res.sendFile('index.html', { root: PUBLIC_DIR });
});

// Central error handler.
app.use((err, _req, res, _next) => {
  const status = err.status || 500;
  if (status >= 500) console.error('Server error:', err);
  res.status(status).json({ error: status >= 500 ? 'Something went wrong on the server.' : err.message });
});

// Get the demo account ready before any bar can arrive.
ensureDemoAccount();
if (getMeta('practiceVersion') !== '2') { // once: start clean on real prices
  resetPractice(config.risk.accountEquity, { actor: 'system', force: true });
  setMeta('practiceVersion', '2');
}
onContractChange(handleContractChange);
onBars(handleBars);  // stops, targets, fills and limits first ...
onBars(() => { onNewBars(); }); // ... then the agent looks for a trade
// Catch up on bars missed while this computer slept before any timed rule runs.
await startFreeFeed();
setInterval(() => {
  try { housekeeping(); } catch (e) { console.error('Housekeeping failed:', e.message); }
}, 20_000);

app.listen(config.port, config.host, () => {
  audit('system', `Server started on http://${config.host}:${config.port} (DEMO)`);
  console.log(`\n  AI Trading Strategy Lab (DEMO)`);
  console.log(`  Listening on http://${config.host}:${config.port}\n`);
  // Seed the cross-input relationship edges (ILLUSTRATIVE priors) into SQLite.
  // IDEMPOTENT: upserts on (from,to,direction), safe to run every boot.
  try {
    const n = seedRelationshipEdges(allEdges());
    console.log(`  Relationship graph: ${n} ILLUSTRATIVE priors seeded.`);
  } catch (e) { console.error('Relationship-edge seed failed:', e.message); }
  // Start the "constantly watching" background loop (B6). It adapts its cadence
  // to the ET session and audits notable market changes.
  startWatchLoop();
  // Start the Layer 1 market-news-ingestion engine (Phase A): keyless sources
  // live (REAL), keyed adapters inert (ADAPTER_PENDING) until keys arrive. Runs
  // an in-process polling loop ALONGSIDE the watch loop (never double-started).
  // Selectable cadence in config.INGESTION (default 30m); respects INGESTION_ENABLED.
  try { startIngestionEngine(); } catch (e) { console.error('Ingestion engine start failed:', e.message); }
});
