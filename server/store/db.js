// =============================================================================
//  db.js — Durable SQLite persistence layer (Phase 1 hardening / M2).
//
//  WHY SQLite via the BUILT-IN `node:sqlite` module:
//    - Zero native build step and zero extra npm dependency — it ships inside
//      Node (stable API surface in Node 22.5+, used here on Node 24). That keeps
//      the project "no-build" and trivially `npm install && npm start`.
//    - Synchronous API (DatabaseSync) → simple, linear, easy-to-read code with
//      no callback/promise juggling, matching the rest of this codebase.
//    - A single self-contained file on disk (server/data/lab.db) that survives
//      process/systemd restarts. No server to run, nothing to configure.
//
//  This module is the ONLY place that talks to SQLite. Everything else
//  (store.js, audit.js) calls the small object-level helpers exported here, so
//  the SQL schema lives in exactly one spot and is easy for a solo dev to read.
//
//  APPEND-ONLY AUDIT: there is deliberately NO update/delete helper for the
//  audit_log table anywhere in this module. See audit.js.
// =============================================================================
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from '../config.js';

// The database file lives under the project (git-ignored runtime state).
// LAB_DB_PATH can override it (handy for tests / throwaway DBs); defaults to
// server/data/lab.db for normal local + deployed runs.
export const DB_PATH = process.env.LAB_DB_PATH || path.join(DATA_DIR, 'lab.db');

// Make sure the data directory exists before opening the file.
fs.mkdirSync(DATA_DIR, { recursive: true });

// Open (or create) the database. `DatabaseSync` opens synchronously.
export const db = new DatabaseSync(DB_PATH);

// WAL mode = better durability + lets reads happen during writes. It creates
// lab.db-wal / lab.db-shm sidecar files (git-ignored). synchronous=NORMAL is
// the recommended, durable-enough + fast pairing with WAL.
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA synchronous = NORMAL;');

// ---------------------------------------------------------------------------
//  Schema — idempotent CREATE TABLE IF NOT EXISTS migrations (run every boot).
// ---------------------------------------------------------------------------
db.exec(`
  -- audit_log: STRICTLY APPEND-ONLY. Every meaningful event (data pull, signal,
  -- vote, order, approval, kill, deploy, system) is inserted here and NEVER
  -- updated or deleted. 'id' is assigned by SQLite so ids are durable & unique.
  CREATE TABLE IF NOT EXISTS audit_log (
    id       INTEGER PRIMARY KEY AUTOINCREMENT,
    ts       TEXT    NOT NULL,              -- ISO timestamp
    category TEXT    NOT NULL,              -- event type: data/vote/order/approval/risk/kill/deploy/system
    actor    TEXT    NOT NULL DEFAULT 'system',
    message  TEXT    NOT NULL,              -- human-readable summary
    payload  TEXT                           -- JSON string of structured details (nullable)
  );

  -- deployments: APPROVED strategy deployments (one per approved strategy run).
  CREATE TABLE IF NOT EXISTS deployments (
    id            TEXT PRIMARY KEY,         -- e.g. 'dep_7'
    strategy_id   TEXT NOT NULL,
    strategy_name TEXT,
    symbol        TEXT,
    data_source   TEXT,                     -- synthetic (no real price feed wired; Yahoo removed)
    approved_by   TEXT,
    approved_at   TEXT,                     -- ISO timestamp
    status        TEXT                      -- live-demo / blocked / closed
  );

  -- positions: DEMO positions incl. ATR-derived stop/take-profit, size & pnl.
  -- deployment_id is a logical link to deployments.id (not FK-enforced to keep
  -- insert ordering simple).
  CREATE TABLE IF NOT EXISTS positions (
    id            TEXT PRIMARY KEY,         -- e.g. 'pos_8'
    deployment_id TEXT,
    symbol        TEXT,
    strategy_name TEXT,
    side          TEXT,                     -- 'long' | 'short'
    qty           REAL,
    entry         REAL,
    stop          REAL,                     -- ATR-based stop-loss
    take_profit   REAL,                     -- ATR-based take-profit
    risk_amount   REAL,
    notional      REAL,
    status        TEXT,                     -- 'open' | 'closed'
    opened_at     TEXT,
    exit          REAL,
    pnl           REAL,                     -- realized PnL once closed
    closed_at     TEXT,
    close_reason  TEXT,                     -- stop-loss / take-profit / kill-switch / manual
    demo          INTEGER DEFAULT 1         -- always 1 in Phase 1 (clearly simulated)
  );

  -- approvals: explicit approve/reject decisions at the Approval Gate. This is
  -- in addition to the audit_log entry, giving a clean decision ledger.
  CREATE TABLE IF NOT EXISTS approvals (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    ts          TEXT NOT NULL,              -- ISO timestamp
    strategy_id TEXT NOT NULL,
    decision    TEXT NOT NULL,              -- 'approved' | 'rejected'
    actor       TEXT,
    summary     TEXT                        -- short human/JSON summary of the decision
  );

  -- risk_state: a SINGLE-ROW (id=1) snapshot of the live risk engine so the
  -- kill switch / daily-loss halt / equity survive restarts.
  CREATE TABLE IF NOT EXISTS risk_state (
    id                  INTEGER PRIMARY KEY CHECK (id = 1),
    equity              REAL,
    start_of_day_equity REAL,
    realized_pnl_today  REAL,
    halted              INTEGER,            -- 0/1
    halt_reason         TEXT,
    kill_switch         INTEGER,            -- 0/1
    agents_enabled      INTEGER             -- 0/1
  );

  -- meta: tiny key/value table for durable counters (e.g. the nextId sequence).
  CREATE TABLE IF NOT EXISTS meta (
    key   TEXT PRIMARY KEY,
    value TEXT
  );

  -- accounts: CONFIG-ONLY account / prop-challenge profiles (D9). NO broker
  -- credentials are ever stored here (the broker-link fields are disabled in the
  -- UI in Phase 1). Each row holds the prop-firm rule configuration that the
  -- demo-enforced propRules engine reads. 'active' marks the single profile the
  -- demo currently enforces (DEMO by default in Phase 1).
  CREATE TABLE IF NOT EXISTS accounts (
    id               TEXT PRIMARY KEY,       -- e.g. 'acct_1'
    label            TEXT,                   -- human name
    type             TEXT,                   -- DEMO | PROP_CHALLENGE | LIVE_FUNDED
    firm             TEXT,                   -- 'Tradeify' | 'none'
    plan             TEXT,                   -- 'Growth' | 'Lightning' | 'Select' | null
    account_size     REAL,                   -- starting balance (USD)
    trailing_max_dd  REAL,                   -- end-of-day trailing max drawdown (USD, off HWM)
    daily_loss_limit REAL,                   -- daily loss limit (USD; null = none)
    consistency_pct  REAL,                   -- payout consistency cap (fraction; null = none)
    profit_target    REAL,                   -- eval profit target (USD; null = none)
    flatten_by_et    TEXT,                   -- e.g. '16:45' ET hard flatten
    rules            TEXT,                   -- JSON: {noHedging,tenSecondRule,minTradesPerWeek,...}
    config           TEXT,                   -- JSON: extra config incl. DISABLED broker-link fields
    active           INTEGER DEFAULT 0,      -- 1 = the profile the demo enforces now
    status           TEXT,                   -- 'active' | 'configured' | 'locked'
    created_at       TEXT
  );

  -- relationship_edges: FOUNDATION ("seed") layer for cross-input interaction
  -- learning. Stores the hand-seeded ILLUSTRATIVE priors (how instruments affect
  -- each other) so the FUTURE learning engine can read them back and, later,
  -- update strengths from observations. 'label' is ALWAYS 'ILLUSTRATIVE_PRIOR'
  -- here — these are domain knowledge, NOT measured correlations. The
  -- (from_sym,to_sym,direction) triple is unique so re-seeding is idempotent.
  CREATE TABLE IF NOT EXISTS relationship_edges (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    from_sym       TEXT NOT NULL,
    to_sym         TEXT NOT NULL,
    direction      TEXT NOT NULL,            -- positive | inverse | lead-lag
    strength_prior REAL,                     -- 0..1 hand-seeded belief
    relation       TEXT,                     -- peer | constituent | intermarket | sector
    rationale      TEXT,
    label          TEXT NOT NULL,            -- ILLUSTRATIVE_PRIOR
    seeded_at      TEXT,
    UNIQUE(from_sym, to_sym, direction)
  );

  -- raw_payloads: raw adapter payloads kept for 30 days (SKILL: backtest
  -- provenance — "which sources were actually useful"). Pruned by fetched_at.
  CREATE TABLE IF NOT EXISTS raw_payloads (
    id         TEXT PRIMARY KEY,            -- sha1(source_id + fetched_at + n)
    source_id  TEXT NOT NULL,
    fetched_at TEXT NOT NULL,               -- ISO UTC
    status     TEXT,                        -- ok | down | ADAPTER_PENDING | degraded
    payload    TEXT                         -- JSON string of the raw items/response
  );

  -- news_items: normalized, deduped, scored items (the clean feed). Pruned when
  -- published_at is older than 24h (SKILL). 'label' carries the honesty tag.
  CREATE TABLE IF NOT EXISTS news_items (
    id                 TEXT PRIMARY KEY,     -- sha1(url or headline+source)
    headline           TEXT NOT NULL,
    summary            TEXT,
    url                TEXT,
    sources            TEXT,                 -- JSON array of source ids
    duplicate_count    INTEGER DEFAULT 1,
    credibility        TEXT,                 -- official|wire|established|low|company
    published_at       TEXT,                 -- UTC ISO
    received_at        TEXT,                 -- UTC ISO (first seen)
    tickers            TEXT,                 -- JSON array
    nq_channels        TEXT,                 -- JSON array
    nq_relevance       TEXT,                 -- high|medium|low|none
    provider_sentiment TEXT,                 -- JSON array [{provider,score}] or null
    event_type         TEXT,                 -- news|release|filing|central_bank|policy|geopolitics|calendar
    impact_score       REAL,                 -- 0..1 rule-based
    label              TEXT NOT NULL,        -- REAL | ADAPTER_PENDING | ILLUSTRATIVE
    weekend            INTEGER DEFAULT 0     -- 1 if ingested on a weekend (labelled)
  );

  -- ingestion_health: one row per cycle — heartbeat + per-source status + feed_ok.
  CREATE TABLE IF NOT EXISTS ingestion_health (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    heartbeat_at TEXT NOT NULL,              -- UTC ISO
    cycle_ms     INTEGER,
    cadence      TEXT,                       -- cadence key used
    feed_ok      INTEGER,                    -- 0/1
    weekend      INTEGER DEFAULT 0,
    sources      TEXT,                       -- JSON map sourceId -> {status,...}
    stats        TEXT,                       -- JSON {fetched,dropped24h,deduped,kept}
    notes        TEXT
  );

  -- news_items_history: HISTORICAL BACKFILL store (past ~365 days). Kept SEPARATE
  -- from the realtime news_items table so (a) the 24h prune never deletes year-old
  -- rows, and (b) the realtime /items (24h) view is never polluted by history
  -- unless explicitly requested. Dedupe is by id (sha1 of url or headline+source),
  -- so re-running a backfill is idempotent. 'label' is always HISTORICAL_BACKFILL.
  CREATE TABLE IF NOT EXISTS news_items_history (
    id                 TEXT PRIMARY KEY,
    headline           TEXT NOT NULL,
    summary            TEXT,
    url                TEXT,
    sources            TEXT,                 -- JSON array of source ids
    duplicate_count    INTEGER DEFAULT 1,
    credibility        TEXT,
    published_at       TEXT,                 -- UTC ISO (in the PAST)
    received_at        TEXT,                 -- UTC ISO (when backfilled)
    tickers            TEXT,
    nq_channels        TEXT,
    nq_relevance       TEXT,
    provider_sentiment TEXT,
    event_type         TEXT,
    impact_score       REAL,
    label              TEXT NOT NULL,        -- HISTORICAL_BACKFILL
    origin             TEXT NOT NULL DEFAULT 'HISTORICAL_BACKFILL',
    weekend            INTEGER DEFAULT 0,
    backfill_source    TEXT,                 -- gdelt | edgar | fedreg | fred | av
    backfilled_at      TEXT                  -- ISO UTC of the backfill run
  );
  CREATE INDEX IF NOT EXISTS idx_history_published ON news_items_history(published_at);
  CREATE INDEX IF NOT EXISTS idx_history_source ON news_items_history(backfill_source);

  -- interaction_observations: EMPTY groundwork for the future engine. Each row
  -- will be a REAL observed co-move between two instruments around a news event
  -- (appended by the future learning engine — NOTHING writes here in this
  -- milestone). Honesty label defaults clarify any row's provenance.
  CREATE TABLE IF NOT EXISTS interaction_observations (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    ts            TEXT NOT NULL,             -- ISO time of the observation
    from_sym      TEXT NOT NULL,
    to_sym        TEXT NOT NULL,
    direction     TEXT,                      -- observed direction (positive|inverse)
    observed_score REAL,                     -- measured interaction strength (0..1)
    window_label  TEXT,                      -- e.g. news event / session window id
    source_ids    TEXT,                      -- JSON array of contributing source ids
    label         TEXT NOT NULL DEFAULT 'OBSERVED',  -- OBSERVED (vs ILLUSTRATIVE priors)
    notes         TEXT
  );

  -- agent_messages: APPEND-ONLY durable "who-said-what" trail for the agent
  -- ecosystem (services/agents/*). Every message an agent publishes on the bus is
  -- persisted here so the coordination fabric has an auditable history separate
  -- from the human-facing audit_log. Like audit_log there is deliberately NO
  -- update/delete helper — it is an append-only record. Each row carries its
  -- data_source + honesty label so nothing synthetic can ever read as real.
  CREATE TABLE IF NOT EXISTS agent_messages (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    ts          TEXT NOT NULL,              -- ISO timestamp (stamped by the bus)
    from_agent  TEXT NOT NULL,             -- publishing agent id (e.g. 'BreadthAgent')
    type        TEXT NOT NULL,             -- finding | alert | reaction | status
    topic       TEXT,                       -- short subject key (e.g. 'breadth', 'macro')
    payload     TEXT,                       -- JSON string of structured details (nullable)
    data_source TEXT,                       -- synthetic | real | illustrative | na
    label       TEXT                        -- human-readable honesty label
  );

  -- historical_bars: REAL user-uploaded OHLCV history (via the CSV loader) for
  -- ES/NQ/MES/MNQ etc. These are the ONLY bars in the system that may carry
  -- data_source='historical_csv' (REAL). One row per (symbol, timeframe, bar
  -- time); re-uploading the same bar upserts it. Kept separate from synthetic
  -- bars (which are generated on the fly, never stored) so the two can NEVER be
  -- confused — a backtest reads REAL bars from here only when they exist.
  CREATE TABLE IF NOT EXISTS historical_bars (
    symbol     TEXT NOT NULL,              -- e.g. 'MES'
    timeframe  TEXT NOT NULL,              -- 'daily' | 'hourly' | 'minute'
    t          INTEGER NOT NULL,           -- bar time (epoch ms, UTC)
    open       REAL NOT NULL,
    high       REAL NOT NULL,
    low        REAL NOT NULL,
    close      REAL NOT NULL,
    volume     REAL,                        -- nullable (some feeds omit volume)
    source     TEXT,                        -- free-text provenance (filename / feed)
    loaded_at  TEXT NOT NULL,              -- ISO time this bar was ingested
    PRIMARY KEY (symbol, timeframe, t)
  );
`);

// ---------------------------------------------------------------------------
//  Lightweight additive migrations for columns added after a table first
//  shipped. node:sqlite has no "ADD COLUMN IF NOT EXISTS", so we introspect
//  with PRAGMA table_info and ALTER only when the column is genuinely missing.
//  Idempotent + safe to run on every boot.
// ---------------------------------------------------------------------------
function ensureColumn(table, column, ddl) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all();
  if (!cols.some((c) => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
  }
}
// interaction_observations gained a data_source column when SYNTHETIC learning
// was enabled (per user directive). Existing rows predate synthetic learning —
// under the old gate ONLY real-on-real co-moves were ever recorded — so they are
// correctly backfilled as 'real'. New rows set it explicitly.
ensureColumn('interaction_observations', 'data_source',
  `data_source TEXT NOT NULL DEFAULT 'real'`);

// ---------------------------------------------------------------------------
//  Prepared statements (compiled once, reused — fast and safe from injection).
// ---------------------------------------------------------------------------
const stmtInsertAudit = db.prepare(
  `INSERT INTO audit_log (ts, category, actor, message, payload) VALUES (?, ?, ?, ?, ?)`,
);
const stmtSelectAuditAsc = db.prepare(`SELECT * FROM audit_log ORDER BY id ASC`);
const stmtSelectAuditDesc = db.prepare(`SELECT * FROM audit_log ORDER BY id DESC`);

const stmtUpsertDeployment = db.prepare(`
  INSERT INTO deployments
    (id, strategy_id, strategy_name, symbol, data_source, approved_by, approved_at, status)
  VALUES (@id, @strategy_id, @strategy_name, @symbol, @data_source, @approved_by, @approved_at, @status)
  ON CONFLICT(id) DO UPDATE SET
    strategy_id=excluded.strategy_id, strategy_name=excluded.strategy_name,
    symbol=excluded.symbol, data_source=excluded.data_source,
    approved_by=excluded.approved_by, approved_at=excluded.approved_at, status=excluded.status
`);
const stmtSelectDeployments = db.prepare(`SELECT * FROM deployments ORDER BY rowid ASC`);

const stmtUpsertPosition = db.prepare(`
  INSERT INTO positions
    (id, deployment_id, symbol, strategy_name, side, qty, entry, stop, take_profit,
     risk_amount, notional, status, opened_at, exit, pnl, closed_at, close_reason, demo)
  VALUES
    (@id, @deployment_id, @symbol, @strategy_name, @side, @qty, @entry, @stop, @take_profit,
     @risk_amount, @notional, @status, @opened_at, @exit, @pnl, @closed_at, @close_reason, @demo)
  ON CONFLICT(id) DO UPDATE SET
    deployment_id=excluded.deployment_id, symbol=excluded.symbol,
    strategy_name=excluded.strategy_name, side=excluded.side, qty=excluded.qty,
    entry=excluded.entry, stop=excluded.stop, take_profit=excluded.take_profit,
    risk_amount=excluded.risk_amount, notional=excluded.notional, status=excluded.status,
    opened_at=excluded.opened_at, exit=excluded.exit, pnl=excluded.pnl,
    closed_at=excluded.closed_at, close_reason=excluded.close_reason, demo=excluded.demo
`);
const stmtSelectPositions = db.prepare(`SELECT * FROM positions ORDER BY rowid ASC`);

const stmtInsertApproval = db.prepare(
  `INSERT INTO approvals (ts, strategy_id, decision, actor, summary) VALUES (?, ?, ?, ?, ?)`,
);

const stmtUpsertRisk = db.prepare(`
  INSERT INTO risk_state
    (id, equity, start_of_day_equity, realized_pnl_today, halted, halt_reason, kill_switch, agents_enabled)
  VALUES (1, @equity, @start_of_day_equity, @realized_pnl_today, @halted, @halt_reason, @kill_switch, @agents_enabled)
  ON CONFLICT(id) DO UPDATE SET
    equity=excluded.equity, start_of_day_equity=excluded.start_of_day_equity,
    realized_pnl_today=excluded.realized_pnl_today, halted=excluded.halted,
    halt_reason=excluded.halt_reason, kill_switch=excluded.kill_switch,
    agents_enabled=excluded.agents_enabled
`);
const stmtSelectRisk = db.prepare(`SELECT * FROM risk_state WHERE id = 1`);

const stmtGetMeta = db.prepare(`SELECT value FROM meta WHERE key = ?`);
const stmtSetMeta = db.prepare(
  `INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
);

const stmtUpsertAccount = db.prepare(`
  INSERT INTO accounts
    (id, label, type, firm, plan, account_size, trailing_max_dd, daily_loss_limit,
     consistency_pct, profit_target, flatten_by_et, rules, config, active, status, created_at)
  VALUES
    (@id, @label, @type, @firm, @plan, @account_size, @trailing_max_dd, @daily_loss_limit,
     @consistency_pct, @profit_target, @flatten_by_et, @rules, @config, @active, @status, @created_at)
  ON CONFLICT(id) DO UPDATE SET
    label=excluded.label, type=excluded.type, firm=excluded.firm, plan=excluded.plan,
    account_size=excluded.account_size, trailing_max_dd=excluded.trailing_max_dd,
    daily_loss_limit=excluded.daily_loss_limit, consistency_pct=excluded.consistency_pct,
    profit_target=excluded.profit_target, flatten_by_et=excluded.flatten_by_et,
    rules=excluded.rules, config=excluded.config, active=excluded.active, status=excluded.status
`);
const stmtSelectAccounts = db.prepare(`SELECT * FROM accounts ORDER BY rowid ASC`);
const stmtClearActive = db.prepare(`UPDATE accounts SET active = 0`);
const stmtSetActive = db.prepare(`UPDATE accounts SET active = 1 WHERE id = ?`);

// relationship_edges (FOUNDATION priors). Upsert keyed by the unique triple so
// re-seeding on every boot is IDEMPOTENT (no duplicate rows, latest prior wins).
const stmtUpsertEdge = db.prepare(`
  INSERT INTO relationship_edges
    (from_sym, to_sym, direction, strength_prior, relation, rationale, label, seeded_at)
  VALUES (@from_sym, @to_sym, @direction, @strength_prior, @relation, @rationale, @label, @seeded_at)
  ON CONFLICT(from_sym, to_sym, direction) DO UPDATE SET
    strength_prior=excluded.strength_prior, relation=excluded.relation,
    rationale=excluded.rationale, label=excluded.label, seeded_at=excluded.seeded_at
`);
const stmtSelectEdges = db.prepare(`SELECT * FROM relationship_edges ORDER BY id ASC`);
const stmtCountEdges = db.prepare(`SELECT COUNT(*) AS n FROM relationship_edges`);

// --- ingestion: raw_payloads / news_items / ingestion_health ---------------
const stmtInsertRaw = db.prepare(
  `INSERT OR REPLACE INTO raw_payloads (id, source_id, fetched_at, status, payload)
   VALUES (@id, @source_id, @fetched_at, @status, @payload)`,
);
const stmtPruneRaw = db.prepare(`DELETE FROM raw_payloads WHERE fetched_at < ?`);
const stmtCountRaw = db.prepare(`SELECT COUNT(*) AS n FROM raw_payloads`);

const stmtUpsertNewsItem = db.prepare(`
  INSERT INTO news_items
    (id, headline, summary, url, sources, duplicate_count, credibility, published_at,
     received_at, tickers, nq_channels, nq_relevance, provider_sentiment, event_type,
     impact_score, label, weekend)
  VALUES
    (@id, @headline, @summary, @url, @sources, @duplicate_count, @credibility, @published_at,
     @received_at, @tickers, @nq_channels, @nq_relevance, @provider_sentiment, @event_type,
     @impact_score, @label, @weekend)
  ON CONFLICT(id) DO UPDATE SET
    duplicate_count=excluded.duplicate_count, sources=excluded.sources,
    headline=excluded.headline, impact_score=excluded.impact_score
`);
const stmtSelectNewsRecent = db.prepare(
  `SELECT * FROM news_items ORDER BY published_at DESC LIMIT ?`,
);
const stmtSelectNewsSince = db.prepare(
  `SELECT * FROM news_items WHERE published_at >= ? ORDER BY published_at DESC`,
);
const stmtPruneNews = db.prepare(`DELETE FROM news_items WHERE published_at < ?`);
const stmtCountNews = db.prepare(`SELECT COUNT(*) AS n FROM news_items`);

const stmtInsertHealth = db.prepare(`
  INSERT INTO ingestion_health
    (heartbeat_at, cycle_ms, cadence, feed_ok, weekend, sources, stats, notes)
  VALUES (@heartbeat_at, @cycle_ms, @cadence, @feed_ok, @weekend, @sources, @stats, @notes)
`);
const stmtLatestHealth = db.prepare(`SELECT * FROM ingestion_health ORDER BY id DESC LIMIT 1`);
const stmtPruneHealth = db.prepare(
  `DELETE FROM ingestion_health WHERE id NOT IN (SELECT id FROM ingestion_health ORDER BY id DESC LIMIT ?)`,
);

// --- historical backfill: news_items_history -------------------------------
const stmtUpsertHistory = db.prepare(`
  INSERT INTO news_items_history
    (id, headline, summary, url, sources, duplicate_count, credibility, published_at,
     received_at, tickers, nq_channels, nq_relevance, provider_sentiment, event_type,
     impact_score, label, origin, weekend, backfill_source, backfilled_at)
  VALUES
    (@id, @headline, @summary, @url, @sources, @duplicate_count, @credibility, @published_at,
     @received_at, @tickers, @nq_channels, @nq_relevance, @provider_sentiment, @event_type,
     @impact_score, @label, @origin, @weekend, @backfill_source, @backfilled_at)
  ON CONFLICT(id) DO UPDATE SET
    duplicate_count = news_items_history.duplicate_count + 1,
    sources = excluded.sources,
    impact_score = excluded.impact_score
`);
const stmtHistoryExists = db.prepare(`SELECT 1 AS hit FROM news_items_history WHERE id = ?`);
const stmtNewsExists = db.prepare(`SELECT 1 AS hit FROM news_items WHERE id = ?`);
const stmtCountHistory = db.prepare(`SELECT COUNT(*) AS n FROM news_items_history`);
const stmtCountHistoryBySource = db.prepare(
  `SELECT backfill_source AS src, COUNT(*) AS n FROM news_items_history GROUP BY backfill_source`,
);
// Flexible filtered select (built dynamically in loadHistory; keep one base stmt).
const stmtSelectHistoryRecent = db.prepare(
  `SELECT * FROM news_items_history ORDER BY published_at DESC LIMIT ?`,
);

// interaction_observations — the cross-input learning engine appends co-move
// rows here (real AND, since the user enabled it, synthetic — each row's
// data_source keeps the two distinguishable).
const stmtInsertObservation = db.prepare(`
  INSERT INTO interaction_observations
    (ts, from_sym, to_sym, direction, observed_score, window_label, source_ids, label, notes, data_source)
  VALUES (@ts, @from_sym, @to_sym, @direction, @observed_score, @window_label, @source_ids, @label, @notes, @data_source)
`);
const stmtSelectObservations = db.prepare(
  `SELECT * FROM interaction_observations ORDER BY id DESC LIMIT ?`,
);
const stmtCountObservations = db.prepare(`SELECT COUNT(*) AS n FROM interaction_observations`);

// agent_messages — APPEND-ONLY bus trail. Insert + flexible filtered select.
const stmtInsertAgentMessage = db.prepare(`
  INSERT INTO agent_messages (ts, from_agent, type, topic, payload, data_source, label)
  VALUES (@ts, @from_agent, @type, @topic, @payload, @data_source, @label)
`);
const stmtCountAgentMessages = db.prepare(`SELECT COUNT(*) AS n FROM agent_messages`);

// ---------------------------------------------------------------------------
//  AUDIT (append-only). No update/delete helpers exist by design.
// ---------------------------------------------------------------------------

/** Insert one audit row. Returns the DB-assigned integer id. */
export function insertAudit({ ts, type, actor = 'system', message, meta = {} }) {
  const payload = meta == null ? null : JSON.stringify(meta);
  const res = stmtInsertAudit.run(ts, type, actor, message, payload);
  return Number(res.lastInsertRowid);
}

/** Read the audit log, mapping DB rows back to the in-app entry shape. */
export function selectAudit(newestFirst = false) {
  const rows = (newestFirst ? stmtSelectAuditDesc : stmtSelectAuditAsc).all();
  return rows.map((r) => ({
    id: r.id,
    ts: r.ts,
    type: r.category,                 // API uses 'type'; column is 'category'
    actor: r.actor,
    message: r.message,
    meta: r.payload ? safeParse(r.payload) : {},
  }));
}

// ---------------------------------------------------------------------------
//  DEPLOYMENTS
// ---------------------------------------------------------------------------

/** Insert or update a deployment (keyed by its string id). */
export function saveDeployment(d) {
  stmtUpsertDeployment.run({
    id: d.id,
    strategy_id: d.strategyId,
    strategy_name: d.strategyName ?? null,
    symbol: d.symbol ?? null,
    data_source: d.dataSource ?? null,
    approved_by: d.approvedBy ?? null,
    approved_at: d.approvedAt ?? null,
    status: d.status ?? null,
  });
}

/** Load all deployments as in-app objects (camelCase). */
export function loadDeployments() {
  return stmtSelectDeployments.all().map((r) => ({
    id: r.id,
    strategyId: r.strategy_id,
    strategyName: r.strategy_name,
    symbol: r.symbol,
    dataSource: r.data_source,
    approvedBy: r.approved_by,
    approvedAt: r.approved_at,
    status: r.status,
  }));
}

// ---------------------------------------------------------------------------
//  POSITIONS
// ---------------------------------------------------------------------------

/** Insert or update a position (keyed by its string id). */
export function savePosition(p) {
  stmtUpsertPosition.run({
    id: p.id,
    deployment_id: p.deploymentId ?? null,
    symbol: p.symbol ?? null,
    strategy_name: p.strategyName ?? null,
    side: p.side ?? null,
    qty: num(p.qty),
    entry: num(p.entry),
    stop: num(p.stop),
    take_profit: num(p.takeProfit),
    risk_amount: num(p.riskAmount),
    notional: num(p.notional),
    status: p.status ?? null,
    opened_at: p.openedAt ?? null,
    exit: num(p.exit),
    pnl: num(p.pnl),
    closed_at: p.closedAt ?? null,
    close_reason: p.closeReason ?? null,
    demo: p.demo === false ? 0 : 1,
  });
}

/** Load all positions as in-app objects (camelCase). */
export function loadPositions() {
  return stmtSelectPositions.all().map((r) => ({
    id: r.id,
    deploymentId: r.deployment_id,
    symbol: r.symbol,
    strategyName: r.strategy_name,
    side: r.side,
    qty: r.qty,
    entry: r.entry,
    stop: r.stop,
    takeProfit: r.take_profit,
    riskAmount: r.risk_amount,
    notional: r.notional,
    status: r.status,
    openedAt: r.opened_at,
    exit: r.exit ?? undefined,
    pnl: r.pnl,
    closedAt: r.closed_at ?? undefined,
    closeReason: r.close_reason ?? undefined,
    demo: r.demo === 1,
  }));
}

// ---------------------------------------------------------------------------
//  APPROVALS (decision ledger)
// ---------------------------------------------------------------------------

/** Append an approve/reject decision record. */
export function insertApproval({ ts, strategyId, decision, actor = 'user', summary = '' }) {
  stmtInsertApproval.run(ts, strategyId, decision, actor, summary);
}

// ---------------------------------------------------------------------------
//  RISK STATE (single row)
// ---------------------------------------------------------------------------

/** Persist the current risk snapshot (upserts the single id=1 row). */
export function saveRiskState(r) {
  stmtUpsertRisk.run({
    equity: num(r.equity),
    start_of_day_equity: num(r.startOfDayEquity),
    realized_pnl_today: num(r.realizedPnlToday),
    halted: r.halted ? 1 : 0,
    halt_reason: r.haltReason ?? null,
    kill_switch: r.killSwitch ? 1 : 0,
    agents_enabled: r.agentsEnabled ? 1 : 0,
  });
}

/** Load the risk snapshot, or null if none has been saved yet. */
export function loadRiskState() {
  const r = stmtSelectRisk.get();
  if (!r) return null;
  return {
    equity: r.equity,
    startOfDayEquity: r.start_of_day_equity,
    realizedPnlToday: r.realized_pnl_today,
    halted: r.halted === 1,
    haltReason: r.halt_reason,
    killSwitch: r.kill_switch === 1,
    agentsEnabled: r.agents_enabled === 1,
  };
}

// ---------------------------------------------------------------------------
//  META (durable key/value)
// ---------------------------------------------------------------------------
export function getMeta(key) {
  const row = stmtGetMeta.get(key);
  return row ? row.value : null;
}
export function setMeta(key, value) {
  stmtSetMeta.run(key, String(value));
}

// ---------------------------------------------------------------------------
//  ACCOUNTS (config-only prop/account profiles — D9). No credentials stored.
// ---------------------------------------------------------------------------

/** Insert or update one account profile (keyed by its string id). */
export function saveAccount(a) {
  stmtUpsertAccount.run({
    id: a.id,
    label: a.label ?? null,
    type: a.type ?? null,
    firm: a.firm ?? null,
    plan: a.plan ?? null,
    account_size: num(a.accountSize),
    trailing_max_dd: num(a.trailingMaxDrawdown),
    daily_loss_limit: num(a.dailyLossLimit),
    consistency_pct: num(a.consistencyPct),
    profit_target: num(a.profitTarget),
    flatten_by_et: a.flattenByET ?? null,
    rules: a.rules == null ? null : JSON.stringify(a.rules),
    config: a.config == null ? null : JSON.stringify(a.config),
    active: a.active ? 1 : 0,
    status: a.status ?? null,
    created_at: a.createdAt ?? new Date().toISOString(),
  });
}

/** Load all account profiles as in-app objects (camelCase). */
export function loadAccounts() {
  return stmtSelectAccounts.all().map((r) => ({
    id: r.id,
    label: r.label,
    type: r.type,
    firm: r.firm,
    plan: r.plan,
    accountSize: r.account_size,
    trailingMaxDrawdown: r.trailing_max_dd,
    dailyLossLimit: r.daily_loss_limit,
    consistencyPct: r.consistency_pct,
    profitTarget: r.profit_target,
    flattenByET: r.flatten_by_et,
    rules: r.rules ? safeParse(r.rules) : {},
    config: r.config ? safeParse(r.config) : {},
    active: r.active === 1,
    status: r.status,
    createdAt: r.created_at,
  }));
}

/** Mark exactly ONE account active (the profile the demo enforces). */
export function setActiveAccount(id) {
  stmtClearActive.run();
  stmtSetActive.run(id);
}

// ---------------------------------------------------------------------------
//  INGESTION: raw payloads (30-day) + news items (24h) + health (per cycle).
// ---------------------------------------------------------------------------

/** Store one raw adapter payload (kept 30 days for provenance). */
export function saveRawPayload({ id, sourceId, fetchedAt, status, payload }) {
  stmtInsertRaw.run({
    id, source_id: sourceId, fetched_at: fetchedAt, status: status ?? null,
    payload: payload == null ? null : (typeof payload === 'string' ? payload : JSON.stringify(payload)),
  });
}

/** Upsert one normalized news item (dedupe-merge on id). */
export function saveNewsItem(it) {
  stmtUpsertNewsItem.run({
    id: it.id,
    headline: it.headline,
    summary: it.summary ?? null,
    url: it.url ?? null,
    sources: JSON.stringify(it.sources || []),
    duplicate_count: it.duplicateCount ?? 1,
    credibility: it.credibility ?? null,
    published_at: it.publishedAt ?? null,
    received_at: it.receivedAt ?? null,
    tickers: JSON.stringify(it.tickers || []),
    nq_channels: JSON.stringify(it.nqChannels || []),
    nq_relevance: it.nqRelevance ?? null,
    provider_sentiment: it.providerSentiment == null ? null : JSON.stringify(it.providerSentiment),
    event_type: it.eventType ?? null,
    impact_score: num(it.impactScore),
    label: it.honestyLabel ?? 'REAL',
    weekend: it.weekend ? 1 : 0,
  });
}

/** Map a news_items row back to the in-app object shape. */
function mapNews(r) {
  return {
    id: r.id, headline: r.headline, summary: r.summary, url: r.url,
    sources: r.sources ? safeParse(r.sources) : [],
    duplicateCount: r.duplicate_count, credibility: r.credibility,
    publishedAt: r.published_at, receivedAt: r.received_at,
    tickers: r.tickers ? safeParse(r.tickers) : [],
    nqChannels: r.nq_channels ? safeParse(r.nq_channels) : [],
    nqRelevance: r.nq_relevance,
    providerSentiment: r.provider_sentiment ? safeParse(r.provider_sentiment) : null,
    eventType: r.event_type, impactScore: r.impact_score,
    honestyLabel: r.label, weekend: r.weekend === 1,
  };
}

/** Recent news items (default 100), newest first. */
export function loadRecentNews(limit = 100) {
  return stmtSelectNewsRecent.all(limit).map(mapNews);
}

/** News items published since an ISO timestamp (used for cross-cycle dedupe). */
export function loadNewsSince(iso) {
  return stmtSelectNewsSince.all(iso).map(mapNews);
}

export function countNewsItems() { return stmtCountNews.get().n; }
export function countRawPayloads() { return stmtCountRaw.get().n; }

/** Record one ingestion-cycle health row. */
export function saveIngestionHealth(h) {
  stmtInsertHealth.run({
    heartbeat_at: h.heartbeatAt,
    cycle_ms: num(h.cycleMs),
    cadence: h.cadence ?? null,
    feed_ok: h.feedOk ? 1 : 0,
    weekend: h.weekend ? 1 : 0,
    sources: h.sources == null ? null : JSON.stringify(h.sources),
    stats: h.stats == null ? null : JSON.stringify(h.stats),
    notes: h.notes ?? null,
  });
}

/** Latest health row (or null), mapped to in-app shape. */
export function loadLatestHealth() {
  const r = stmtLatestHealth.get();
  if (!r) return null;
  return {
    heartbeatAt: r.heartbeat_at, cycleMs: r.cycle_ms, cadence: r.cadence,
    feedOk: r.feed_ok === 1, weekend: r.weekend === 1,
    sources: r.sources ? safeParse(r.sources) : {},
    stats: r.stats ? safeParse(r.stats) : {},
    notes: r.notes,
  };
}

/**
 * Prune per SKILL retention: news items older than itemMaxAgeMs (24h), raw
 * payloads older than rawRetentionMs (30d), and keep only the last N health rows.
 * Returns the deleted counts. Safe to call every cycle.
 */
export function pruneIngestion({ itemMaxAgeMs, rawRetentionMs, keepHealth = 500, now = Date.now() }) {
  const newsCutoff = new Date(now - itemMaxAgeMs).toISOString();
  const rawCutoff = new Date(now - rawRetentionMs).toISOString();
  const news = stmtPruneNews.run(newsCutoff).changes;
  const raw = stmtPruneRaw.run(rawCutoff).changes;
  const health = stmtPruneHealth.run(keepHealth).changes;
  return { news: Number(news), raw: Number(raw), health: Number(health) };
}

// ---------------------------------------------------------------------------
//  HISTORICAL BACKFILL — news_items_history helpers.
// ---------------------------------------------------------------------------

/** True if an id already exists in the REALTIME news_items table. */
export function newsItemExists(id) { return !!stmtNewsExists.get(id); }
/** True if an id already exists in the HISTORY table. */
export function historyItemExists(id) { return !!stmtHistoryExists.get(id); }

/**
 * Upsert one HISTORICAL item (idempotent on id). Re-running a backfill hits ON
 * CONFLICT and does NOT create duplicate rows. Returns 'inserted' | 'updated'.
 *   - origin omitted / 'HISTORICAL_BACKFILL' : a one-off historical pull row.
 *   - origin 'REALTIME_ARCHIVE'              : a live item archived forward into
 *     the corpus (keeps its REAL label) — the GDELT-failure safety net.
 */
export function saveHistoryItem(it, { backfillSource, backfilledAt, origin } = {}) {
  const existed = historyItemExists(it.id);
  stmtUpsertHistory.run({
    id: it.id,
    headline: it.headline,
    summary: it.summary ?? null,
    url: it.url ?? null,
    sources: JSON.stringify(it.sources || []),
    duplicate_count: it.duplicateCount ?? 1,
    credibility: it.credibility ?? null,
    published_at: it.publishedAt ?? null,
    received_at: it.receivedAt ?? null,
    tickers: JSON.stringify(it.tickers || []),
    nq_channels: JSON.stringify(it.nqChannels || []),
    nq_relevance: it.nqRelevance ?? null,
    provider_sentiment: it.providerSentiment == null ? null : JSON.stringify(it.providerSentiment),
    event_type: it.eventType ?? null,
    impact_score: num(it.impactScore),
    // Backfill rows carry label HISTORICAL_BACKFILL; realtime-archived rows keep
    // their REAL label (origin distinguishes the two — see REALTIME_ARCHIVE).
    label: it.honestyLabel || (origin === 'REALTIME_ARCHIVE' ? 'REAL' : 'HISTORICAL_BACKFILL'),
    origin: origin || 'HISTORICAL_BACKFILL',
    weekend: it.weekend ? 1 : 0,
    backfill_source: backfillSource ?? null,
    backfilled_at: backfilledAt ?? new Date().toISOString(),
  });
  return existed ? 'updated' : 'inserted';
}

/** Map a history row back to the in-app object shape (adds origin/backfillSource). */
function mapHistory(r) {
  return {
    id: r.id, headline: r.headline, summary: r.summary, url: r.url,
    sources: r.sources ? safeParse(r.sources) : [],
    duplicateCount: r.duplicate_count, credibility: r.credibility,
    publishedAt: r.published_at, receivedAt: r.received_at,
    tickers: r.tickers ? safeParse(r.tickers) : [],
    nqChannels: r.nq_channels ? safeParse(r.nq_channels) : [],
    nqRelevance: r.nq_relevance,
    providerSentiment: r.provider_sentiment ? safeParse(r.provider_sentiment) : null,
    eventType: r.event_type, impactScore: r.impact_score,
    honestyLabel: r.label, origin: r.origin, weekend: r.weekend === 1,
    backfillSource: r.backfill_source, backfilledAt: r.backfilled_at,
  };
}

/**
 * Load historical items with optional filters. Built dynamically but safely
 * (parameterized). Filters: fromIso/untilIso (published_at range), source
 * (backfill_source), channel (nq_channels contains), limit (<=1000).
 */
export function loadHistory({ fromIso, untilIso, source, channel, limit = 100 } = {}) {
  const where = [];
  const params = [];
  if (fromIso) { where.push('published_at >= ?'); params.push(fromIso); }
  if (untilIso) { where.push('published_at <= ?'); params.push(untilIso); }
  if (source) { where.push('backfill_source = ?'); params.push(source); }
  const lim = Math.min(Math.max(Number(limit) || 100, 1), 1000);
  const over = channel ? Math.min(lim * 4, 4000) : lim; // over-fetch for channel filter
  const sql = `SELECT * FROM news_items_history${where.length ? ' WHERE ' + where.join(' AND ') : ''}`
    + ` ORDER BY published_at DESC LIMIT ?`;
  params.push(over);
  let rows = db.prepare(sql).all(...params).map(mapHistory);
  if (channel) {
    const c = String(channel).toLowerCase();
    rows = rows.filter((it) => Array.isArray(it.nqChannels)
      && it.nqChannels.map((x) => String(x).toLowerCase()).includes(c)).slice(0, lim);
  }
  return rows;
}

/** Count all history rows. */
export function countHistory() { return stmtCountHistory.get().n; }
/** Count history rows grouped by backfill_source => { gdelt: n, ... }. */
export function countHistoryBySource() {
  const out = {};
  for (const r of stmtCountHistoryBySource.all()) out[r.src || 'unknown'] = r.n;
  return out;
}

// ---------------------------------------------------------------------------
//  RELATIONSHIP EDGES (FOUNDATION priors) + INTERACTION OBSERVATIONS (future).
// ---------------------------------------------------------------------------

/** Upsert one relationship edge (idempotent on from/to/direction). */
export function saveRelationshipEdge(e) {
  stmtUpsertEdge.run({
    from_sym: e.from,
    to_sym: e.to,
    direction: e.direction,
    strength_prior: num(e.strengthPrior),
    relation: e.relation ?? null,
    rationale: e.rationale ?? null,
    label: e.label ?? 'ILLUSTRATIVE_PRIOR',
    seeded_at: e.seededAt ?? new Date().toISOString(),
  });
}

/**
 * Seed the relationship_edges table from an array of ILLUSTRATIVE priors.
 * IDEMPOTENT: upserts keyed on (from,to,direction), so running it on every boot
 * never creates duplicates. Returns the row count after seeding.
 */
export function seedRelationshipEdges(edges = []) {
  const seededAt = new Date().toISOString();
  // node:sqlite has no .transaction() helper — wrap manually for one durable write.
  db.exec('BEGIN');
  try {
    for (const e of edges) saveRelationshipEdge({ ...e, seededAt });
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return countRelationshipEdges();
}

/** Load all relationship edges as in-app objects (camelCase). */
export function loadRelationshipEdges() {
  return stmtSelectEdges.all().map((r) => ({
    id: r.id,
    from: r.from_sym,
    to: r.to_sym,
    direction: r.direction,
    strengthPrior: r.strength_prior,
    relation: r.relation,
    rationale: r.rationale,
    label: r.label,
    seededAt: r.seeded_at,
  }));
}

/** Count of seeded relationship edges. */
export function countRelationshipEdges() {
  return stmtCountEdges.get().n;
}

/**
 * Append one observed-interaction (co-move) record for the cross-input learning
 * engine. o.dataSource ('real' | 'synthetic') records the provenance so the two
 * never get conflated downstream. Called by services/interactionLearner.js.
 */
export function insertInteractionObservation(o) {
  stmtInsertObservation.run({
    ts: o.ts ?? new Date().toISOString(),
    from_sym: o.from,
    to_sym: o.to,
    direction: o.direction ?? null,
    observed_score: num(o.observedScore),
    window_label: o.windowLabel ?? null,
    source_ids: o.sourceIds == null ? null : JSON.stringify(o.sourceIds),
    label: o.label ?? 'OBSERVED',
    notes: o.notes ?? null,
    // 'real' | 'synthetic' — keeps synthetic-derived learning distinguishable
    // from (future) real-data learning. Defaults to 'real' for back-compat.
    data_source: o.dataSource ?? 'real',
  });
}

/** Load the most recent observed-interaction records (default 100). */
export function loadInteractionObservations(limit = 100) {
  return stmtSelectObservations.all(limit).map((r) => ({
    id: r.id,
    ts: r.ts,
    from: r.from_sym,
    to: r.to_sym,
    direction: r.direction,
    observedScore: r.observed_score,
    windowLabel: r.window_label,
    sourceIds: r.source_ids ? safeParse(r.source_ids) : [],
    label: r.label,
    notes: r.notes,
    dataSource: r.data_source ?? 'real',
  }));
}

/** Count of observed-interaction records (0 until the future engine runs). */
export function countInteractionObservations() {
  return stmtCountObservations.get().n;
}

// ---------------------------------------------------------------------------
//  AGENT MESSAGES (append-only bus trail). Insert + filtered load + count.
//  No update/delete by design — mirrors the audit_log append-only contract.
// ---------------------------------------------------------------------------

/** Append one agent-bus message. Returns the DB-assigned integer id. */
export function insertAgentMessage(m) {
  const res = stmtInsertAgentMessage.run({
    ts: m.ts ?? new Date().toISOString(),
    from_agent: m.fromAgent ?? 'unknown',
    type: m.type ?? 'status',
    topic: m.topic ?? null,
    payload: m.payload == null ? null : JSON.stringify(m.payload),
    data_source: m.dataSource ?? 'na',
    label: m.label ?? null,
  });
  return Number(res.lastInsertRowid);
}

/**
 * Load recent agent messages, newest first. All filters optional:
 *   since     — only rows with id > since (for incremental UI polling)
 *   limit     — max rows (default 100)
 *   fromAgent — exact agent id
 *   type      — exact message type
 * Built dynamically but with bound params only (injection-safe).
 */
export function loadAgentMessages({ since, limit = 100, fromAgent, type } = {}) {
  const where = [];
  const params = [];
  if (since != null) { where.push('id > ?'); params.push(Number(since)); }
  if (fromAgent) { where.push('from_agent = ?'); params.push(String(fromAgent)); }
  if (type) { where.push('type = ?'); params.push(String(type)); }
  const sql = `SELECT * FROM agent_messages${where.length ? ' WHERE ' + where.join(' AND ') : ''}`
    + ` ORDER BY id DESC LIMIT ?`;
  params.push(Number(limit) || 100);
  return db.prepare(sql).all(...params).map((r) => ({
    id: r.id,
    ts: r.ts,
    fromAgent: r.from_agent,
    type: r.type,
    topic: r.topic,
    payload: r.payload ? safeParse(r.payload) : null,
    dataSource: r.data_source,
    label: r.label,
  }));
}

/** Count of agent-bus messages ever recorded. */
export function countAgentMessages() {
  return stmtCountAgentMessages.get().n;
}

// ===========================================================================
//  historical_bars — REAL user-uploaded OHLCV history (CSV loader).
//  These are the ONLY stored bars and the ONLY ones that may be labelled REAL
//  (data_source='historical_csv'). Synthetic bars are generated on the fly and
//  never written here, so the two can never be confused.
// ===========================================================================
const stmtUpsertHistoricalBar = db.prepare(`
  INSERT INTO historical_bars (symbol, timeframe, t, open, high, low, close, volume, source, loaded_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(symbol, timeframe, t) DO UPDATE SET
    open = excluded.open,
    high = excluded.high,
    low = excluded.low,
    close = excluded.close,
    volume = excluded.volume,
    source = excluded.source,
    loaded_at = excluded.loaded_at
`);
const stmtCountHistoricalAll = db.prepare(`SELECT COUNT(*) AS n FROM historical_bars`);
const stmtCountHistoricalSym = db.prepare(
  `SELECT COUNT(*) AS n FROM historical_bars WHERE symbol = ? AND timeframe = ?`);
const stmtHistoricalSummary = db.prepare(`
  SELECT symbol, timeframe, COUNT(*) AS bars,
         MIN(t) AS firstT, MAX(t) AS lastT, MAX(loaded_at) AS loadedAt
  FROM historical_bars
  GROUP BY symbol, timeframe
  ORDER BY symbol ASC, timeframe ASC
`);

/**
 * Upsert an array of validated OHLCV bars for one (symbol, timeframe) in a single
 * durable transaction. Bars must be pre-validated ({ t, open, high, low, close,
 * volume? }). Returns the number of bars written. IDEMPOTENT per (symbol,tf,t).
 */
export function upsertHistoricalBars(symbol, timeframe, bars = [], source = null) {
  const sym = String(symbol).trim().toUpperCase();
  const tf = String(timeframe).trim().toLowerCase();
  const loadedAt = new Date().toISOString();
  db.exec('BEGIN');
  try {
    for (const b of bars) {
      stmtUpsertHistoricalBar.run(
        sym, tf, Number(b.t),
        Number(b.open), Number(b.high), Number(b.low), Number(b.close),
        b.volume == null ? null : Number(b.volume),
        source == null ? null : String(source),
        loadedAt,
      );
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return bars.length;
}

/**
 * Load stored REAL bars for a (symbol, timeframe), oldest-first. Options:
 *   from / to — inclusive epoch-ms bounds (optional)
 *   limit     — keep only the most recent N (applied after ordering)
 * Returns [] when none exist (caller then falls back to synthetic).
 */
export function loadHistoricalBars(symbol, timeframe, { from, to, limit } = {}) {
  const sym = String(symbol).trim().toUpperCase();
  const tf = String(timeframe).trim().toLowerCase();
  const where = ['symbol = ?', 'timeframe = ?'];
  const params = [sym, tf];
  if (from != null) { where.push('t >= ?'); params.push(Number(from)); }
  if (to != null) { where.push('t <= ?'); params.push(Number(to)); }
  let sql = `SELECT t, open, high, low, close, volume, source FROM historical_bars`
    + ` WHERE ${where.join(' AND ')} ORDER BY t ASC`;
  let rows = db.prepare(sql).all(...params);
  if (limit != null && rows.length > Number(limit)) {
    rows = rows.slice(rows.length - Number(limit));
  }
  return rows.map((r) => ({
    t: r.t, open: r.open, high: r.high, low: r.low, close: r.close,
    volume: r.volume, source: r.source,
  }));
}

/** Count stored REAL bars (whole table, or one symbol+timeframe). */
export function countHistoricalBars(symbol, timeframe) {
  if (symbol && timeframe) {
    return stmtCountHistoricalSym.get(
      String(symbol).trim().toUpperCase(), String(timeframe).trim().toLowerCase()).n;
  }
  return stmtCountHistoricalAll.get().n;
}

/** Per (symbol, timeframe) summary of stored REAL bars for the UI/API. */
export function historicalSummary() {
  return stmtHistoricalSummary.all().map((r) => ({
    symbol: r.symbol,
    timeframe: r.timeframe,
    bars: r.bars,
    firstT: r.firstT,
    lastT: r.lastT,
    first: r.firstT ? new Date(r.firstT).toISOString() : null,
    last: r.lastT ? new Date(r.lastT).toISOString() : null,
    loadedAt: r.loadedAt,
    dataSource: 'historical_csv',
    label: 'REAL — user-supplied CSV',
  }));
}

// ---- tiny internal helpers -------------------------------------------------
function num(v) {
  return v == null || Number.isNaN(v) ? null : Number(v);
}
function safeParse(s) {
  try { return JSON.parse(s); } catch { return {}; }
}
