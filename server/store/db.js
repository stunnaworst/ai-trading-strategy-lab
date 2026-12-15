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
    data_source   TEXT,                     -- yahoo / synthetic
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
`);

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

// interaction_observations (future engine appends; read-only helpers for now).
const stmtInsertObservation = db.prepare(`
  INSERT INTO interaction_observations
    (ts, from_sym, to_sym, direction, observed_score, window_label, source_ids, label, notes)
  VALUES (@ts, @from_sym, @to_sym, @direction, @observed_score, @window_label, @source_ids, @label, @notes)
`);
const stmtSelectObservations = db.prepare(
  `SELECT * FROM interaction_observations ORDER BY id DESC LIMIT ?`,
);
const stmtCountObservations = db.prepare(`SELECT COUNT(*) AS n FROM interaction_observations`);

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
 * Append a REAL observed-interaction record (for the FUTURE learning engine).
 * Not called in this milestone; provided so the engine has a ready writer.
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
  }));
}

/** Count of observed-interaction records (0 until the future engine runs). */
export function countInteractionObservations() {
  return stmtCountObservations.get().n;
}

// ---- tiny internal helpers -------------------------------------------------
function num(v) {
  return v == null || Number.isNaN(v) ? null : Number(v);
}
function safeParse(s) {
  try { return JSON.parse(s); } catch { return {}; }
}
