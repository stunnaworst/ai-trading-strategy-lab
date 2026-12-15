// =============================================================================
//  index.js — Express application entry point.
//
//  Phase 1 (Demo Mode): serves the static frontend from /public and the JSON
//  API from /api. No API keys required. Binds 127.0.0.1 by default (nginx
//  reverse-proxies it in deployment).
// =============================================================================
import express from 'express';
import fs from 'node:fs';
import { config, PUBLIC_DIR, CACHE_DIR, UPLOAD_DIR } from './config.js';
import { apiRouter } from './routes/index.js';
import { audit } from './store/audit.js';
import { startWatchLoop } from './services/watchLoop.js';
import { startIngestionEngine } from './services/ingestionEngine.js';
import { ensureSeedAccounts } from './services/accounts.js';
import { allEdges } from './services/relationshipGraph.js';
import { seedRelationshipEdges } from './store/db.js';

// Ensure runtime data directories exist.
for (const dir of [CACHE_DIR, UPLOAD_DIR]) fs.mkdirSync(dir, { recursive: true });

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '1mb' }));

// Lightweight request log to the audit trail for key actions is handled in
// services; here we keep a minimal console log in dev only.
if (config.env === 'development') {
  app.use((req, _res, next) => { console.log(`${req.method} ${req.url}`); next(); });
}

// API first.
app.use('/api', apiRouter);

// Static frontend (no-cache HTML handled by nginx in prod; fine locally).
app.use(express.static(PUBLIC_DIR, { extensions: ['html'] }));

// SPA-ish fallback to index.html for any non-API GET.
app.get('*', (req, res, next) => {
  if (req.path.startsWith('/api/')) return next();
  res.sendFile('index.html', { root: PUBLIC_DIR });
});

// Central error handler.
app.use((err, _req, res, _next) => {
  console.error('Server error:', err);
  res.status(500).json({ error: err.message || 'Internal server error' });
});

app.listen(config.port, config.host, () => {
  audit('system', `Server started on http://${config.host}:${config.port} (Phase 1 / DEMO)`);
  console.log(`\n  AI Trading Strategy Lab — Phase 1 (DEMO)`);
  console.log(`  Listening on http://${config.host}:${config.port}\n`);
  // Seed the account / prop-challenge profiles on first boot (D9). Idempotent:
  // runs only when the accounts table is empty. Must run after store hydration
  // so nextId() is available.
  try { ensureSeedAccounts(); } catch (e) { console.error('Account seed failed:', e.message); }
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
