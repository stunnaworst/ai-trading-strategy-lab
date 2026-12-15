// =============================================================================
//  server/scripts/backfill.js
//
//  CLI entry point for the HISTORICAL BACKFILL (see services/ingest/backfill.js).
//
//  USAGE:
//    node server/scripts/backfill.js [--days=365] [--sources=gdelt,edgar,fedreg,fred]
//                                    [--sinceDays=N] [--untilDays=N] [--maxPerSource=2000]
//
//  EXAMPLES:
//    # Full default run (past 365 days, all historical sources):
//    node server/scripts/backfill.js
//    # Only FRED + Federal Register, last 90 days:
//    node server/scripts/backfill.js --sources=fred,fedreg --days=90
//    # A narrow test window (days 0..7 ago) for GDELT only:
//    node server/scripts/backfill.js --sources=gdelt --sinceDays=7 --untilDays=0
//
//  NOTES:
//  - Keyed sources (FRED) read their key from process.env (populated from
//    server/.env.ingestion in production). Run with the env sourced if you need
//    FRED locally. No secret VALUES are ever printed by this script.
//  - Prints the JSON summary (counts per source + skipped reasons). Idempotent:
//    re-running does not duplicate rows.
// =============================================================================

import { runBackfill } from '../services/ingest/backfill.js';

function parseArgs(argv) {
  const out = {};
  for (const a of argv.slice(2)) {
    const m = a.match(/^--([a-zA-Z]+)(?:=(.*))?$/);
    if (!m) continue;
    const [, k, v] = m;
    if (k === 'sources') out.sources = (v || '').split(',').map((s) => s.trim()).filter(Boolean);
    else if (['days', 'sinceDays', 'untilDays', 'maxPerSource'].includes(k)) out[k] = Number(v);
    else out[k] = v === undefined ? true : v;
  }
  return out;
}

async function main() {
  const opts = parseArgs(process.argv);
  console.log('[backfill] starting with options:', JSON.stringify(opts));
  const summary = await runBackfill(opts);
  console.log('[backfill] summary:');
  console.log(JSON.stringify(summary, null, 2));
  // Non-zero exit if nothing started or a crash was recorded.
  if (summary.started === false || summary.error) process.exitCode = 1;
}

main().then(() => process.exit(process.exitCode || 0))
  .catch((err) => { console.error('[backfill] fatal:', err && err.message); process.exit(1); });
