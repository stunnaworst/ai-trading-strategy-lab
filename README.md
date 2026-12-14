# AI Trading Strategy Lab — Phase 1 (Demo Mode)

A polished, portfolio-quality web app that fetches **real** historical market data, runs a
**visible multi-agent research → backtest → ranking pipeline**, and simulates **demo trade
execution** with **real server-side risk controls**. No API keys. No build step. It works the
moment you open it.

> ⚠️ **Not financial advice.** Everything here is for research and education. Backtests are
> hypothetical and are **not** a guarantee of future returns. Demo trades use simulated money.

This is **Phase 1 of 3**. Phase 1 is complete and self-contained. Phases 2 (paper/testnet) and
3 (live) are **intentionally not implemented** — the UI shows clearly-disabled scaffolding for
them, and this README documents exactly what they will require.

---

## Table of contents
- [Stack](#stack)
- [Run locally](#run-locally)
- [Architecture](#architecture)
- [Project structure](#project-structure)
- [Phase 1 feature map](#phase-1-feature-map)
- [Honesty labels](#honesty-labels)
- [News guard (market-data-news-guard skill)](#news-guard-market-data-news-guard-skill-phase-1-subset)
- [Risk controls (enforced server-side)](#risk-controls-enforced-server-side)
- [Modes](#modes)
- [Security](#security)
- [API reference](#api-reference)
- [What Phase 1 does NOT yet do](#what-phase-1-does-not-yet-do)
- [Roadmap: Phase 2 & 3](#roadmap-phase-2--3)
- [Deployment](#deployment)

---

## Stack

Deliberately simple, readable, and **no-build** so a solo HTML/CSS/JS developer can read and
extend every line.

- **Backend:** Node.js + Express. Modular ESM (no TypeScript, no bundler).
- **Frontend:** Vanilla JavaScript with native ES modules (`<script type="module">`) + plain CSS
  using custom properties for the design system. **No framework, no build step.**
- **Charts:** [Chart.js](https://www.chartjs.org/) 4.x, **vendored locally** into
  `public/vendor/chart.umd.min.js` (no CDN dependency at runtime).
- **Research map:** hand-written **SVG** force-ish layout (`public/js/researchMap.js`) — chosen
  over a heavyweight graph library so it stays editable.

Everything runs with `npm install && npm start`.

---

## Run locally

Requires Node.js **18+** (developed and verified on Node 24).

```bash
npm install
npm start
# then open http://localhost:4178
```

Dev mode with auto-restart on file changes:

```bash
npm run dev
```

The server binds **127.0.0.1:4178** by default. Override with `PORT=xxxx npm start`.

No configuration or API keys are needed. On first run it fetches real historical data from
public endpoints (see below); if a provider is unreachable it transparently falls back to
**clearly-labelled synthetic data** so the pipeline always completes.

### Data sources (no keys)
Phase 1 real data is **NASDAQ-listed instruments only**, served by Yahoo Finance.
- **NASDAQ equities** (AAPL, MSFT, NVDA, GOOGL, AMZN, TSLA, META, AMD, NFLX) and
  the **NASDAQ-100 ETF** (QQQ): Yahoo Finance public chart endpoint.
- **Fallback:** deterministic synthetic OHLCV, always badged `SYNTHETIC` in the UI.
- **Crypto (Binance testnet)** is intentionally out of scope here — it's a **Phase 2**
  item (PAPER mode), not part of the Phase-1 real-data universe.

---

## Architecture

```
Browser (vanilla ES modules)
   │  fetch() + EventSource (SSE)
   ▼
Express server (server/index.js)
   ├── routes/      HTTP + SSE endpoints
   ├── services/    data, indicators, strategies, backtest, pipeline, sentiment, research
   ├── agents/      9 named agents that each contribute a stage + a vote
   ├── risk/        server-side risk manager + Phase-2 alert stubs
   └── store/       durable SQLite persistence (app state + append-only audit log)
```

### Durable persistence (SQLite)

App state is **persisted to a local SQLite database** (`server/data/lab.db`, git-ignored) so
the **audit trail, approvals, deployments and demo positions survive server restarts** — this
completes Phase 1 hardening and lays the foundation for the tamper-evident audit log Phase 3
requires.

- Uses Node's **built-in `node:sqlite`** module — no native build step and no extra npm
  dependency, keeping the project no-build and `npm install && npm start`-simple. (Falls back to
  documented alternatives only if ever needed; none required on Node 24.)
- `server/store/db.js` is the single module that talks to SQLite: it runs idempotent
  `CREATE TABLE IF NOT EXISTS` migrations on startup and exposes small object-level helpers.
- `server/store/store.js` hydrates its in-memory `state` from the DB on boot and writes changes
  back via `persist*()` helpers; `server/store/audit.js` writes/reads the audit trail.
- **The audit log is strictly append-only on disk**: `db.js`/`audit.js` only ever `INSERT` and
  `SELECT` against `audit_log` — there is no `UPDATE`/`DELETE` path to it anywhere.
- Tables: `audit_log` (append-only id/ts/category/actor/message/payload), `deployments`,
  `positions` (incl. ATR stop/take-profit, size, status, pnl), `approvals` (decision ledger),
  `risk_state` (single-row snapshot: equity, halt, kill-switch), and `meta` (durable id counter).
- The market-data cache under `server/data/cache/` is separate (data caching, not app state).
- Transient-only (not persisted): the latest pipeline run (`lastRun`, regenerated by re-running
  the pipeline) and per-tick mark-to-market unrealized PnL (recomputed each tick).

### The pipeline (8 visible stages, streamed live over SSE)

When you click **Run Pipeline**, the server orchestrates nine agents and streams every log line
to the browser via Server-Sent Events (`GET /api/pipeline/stream/:runId`):

1. **Market Data Agent** — fetches OHLCV (real or synthetic, labelled).
2. **Indicators Agent** — computes SMA, EMA, RSI, MACD, ATR, Bollinger, Donchian.
3. **Regime Agent** — classifies trend/range/volatility regime.
4. **Sentiment Agent** — lexicon-based demo sentiment score (illustrative).
5. **Research Agent** — parses uploaded PDFs / arXiv / SSRN links into strategy ideas.
6. **Strategy Generation Agent** — proposes parameterized strategies from 6 families.
7. **Backtest Agent** — in-sample / out-of-sample split, fees + slippage, walk-forward,
   parameter sensitivity.
8. **Ranking Agent** — scores and ranks candidates by risk-adjusted metrics.
9. **Execution Agent** — prepares the top candidate for the **approval gate** (does **not**
   auto-deploy).

Each agent also casts a **vote** (bullish / neutral / bearish with a confidence), and the UI
shows the aggregate **consensus** and a per-agent "How the AI decided" explanation chain.

### Approval gate (nothing deploys without you)

Clicking **Deploy** never deploys directly. It opens a gate that first shows a **summary**, the
**risk checks**, and the **agent votes**. Only after you click **Approve** does the demo
strategy go live into simulated monitoring. **Every approval and every rejection is appended to
the audit log** (timestamp, strategy, decision).

---

## Project structure

```
ai-trading-strategy-lab/
├── package.json            # deps: express, multer, pdf-parse; scripts: start, dev
├── .gitignore              # node_modules, .env, caches, uploads, logs
├── .env.example            # documents future (Phase 2/3) keys — none used in Phase 1
├── README.md
├── deploy/                 # systemd unit + nginx vhost + install script (see Deployment)
│   ├── ai-trading-lab.service
│   ├── ai-trading-lab-demo.conf
│   └── install.sh
├── server/
│   ├── index.js            # Express entry
│   ├── config.js           # port/host, symbol universe, fees/slippage, risk defaults
│   ├── routes/             # data, pipeline, research, trading, risk, audit, index
│   ├── services/
│   │   ├── dataService.js  # Yahoo Finance (NASDAQ) + synthetic fallback
│   │   ├── cache.js        # on-disk OHLCV cache
│   │   ├── indicators.js   # SMA/EMA/RSI/MACD/ATR/Bollinger/Donchian
│   │   ├── strategies.js   # 6 strategy families
│   │   ├── backtest.js     # fees, slippage, IS/OOS, walk-forward, sensitivity
│   │   ├── sentiment.js    # lexicon demo sentiment
│   │   ├── research.js     # PDF + arXiv/SSRN parsing
│   │   ├── pipeline.js     # 8-stage SSE orchestrator
│   │   ├── demoTrading.js  # demo deploy + simulated price ticks
│   │   └── secretsHelper.js# pattern for reading keys from process.env (unused in Phase 1)
│   ├── agents/             # 9 agents + registry (index.js)
│   ├── risk/
│   │   ├── riskManager.js  # 2% sizing, ATR stops/TP, daily loss halt, kill switch
│   │   └── alertsStub.js   # Phase-2 Telegram alert interface (no-op stub)
│   └── store/
│       ├── db.js           # SQLite persistence layer (schema + helpers)
│       ├── store.js        # app state, hydrated from + persisted to SQLite
│       └── audit.js        # append-only audit log (durable in SQLite)
└── public/
    ├── index.html
    ├── css/styles.css      # dark design system, responsive, a11y, reduced-motion
    ├── vendor/chart.umd.min.js
    └── js/                 # api, pipeline, agents, strategies, charts, researchMap,
                            # trading, audit, modes, main
```

---

## Phase 1 feature map

| Feature | Where | Status |
|---|---|---|
| Real historical data (NASDAQ equities + ETF, Yahoo Finance) | `services/dataService.js` | ✅ Working |
| Labelled synthetic fallback | `services/dataService.js` | ✅ Working |
| 7 technical indicators | `services/indicators.js` | ✅ Working |
| 6 strategy families | `services/strategies.js` | ✅ Working |
| Backtest w/ fees, slippage, IS/OOS, walk-forward, sensitivity | `services/backtest.js` | ✅ Working |
| 9-agent pipeline, streamed live (SSE) | `services/pipeline.js`, `agents/` | ✅ Working |
| Agent votes + consensus + decision chains | `agents/index.js`, `public/js/agents.js` | ✅ Working |
| Research ingestion (PDF / arXiv / SSRN) | `services/research.js` | ✅ Working |
| Custom SVG research map | `public/js/researchMap.js` | ✅ Working |
| Approval gate (summary + risk + votes → approve/reject) | `routes/trading.js`, `public/js/trading.js` | ✅ Working |
| Demo trade execution + live PnL ticks | `services/demoTrading.js` | ✅ Working |
| **News-guard gate** (HARD block on new demo entries in the no-trade window; fail-closed) | `services/newsGuard.js`, `config.js` `NEWS_GUARD` | ✅ Working — calendar basis is **ILLUSTRATIVE/APPROXIMATE** (not a real red-folder feed) |
| **Fail-closed synthetic-data block** (no new demo entry when sizing OHLCV is synthetic) | `services/demoTrading.js` | ✅ Working |
| **Step-6 decision-support output** (`tradeAllowed: YES/NO`, sources, disagreements, facts/opinions, citations, confidence) | `services/decisionSupport.js` | ✅ Working — single-source (Yahoo) + ILLUSTRATIVE calendar, confidence capped low by design |
| Server-side risk controls (see below) | `risk/riskManager.js` | ✅ Working |
| Append-only audit log | `store/audit.js` | ✅ Working |
| Durable SQLite persistence (survives restarts) | `store/db.js`, `store/store.js` | ✅ Working |
| Mode selector (DEMO active; PAPER/LIVE disabled) | `public/js/modes.js` | ✅ UI scaffold |
| Charts (price + equity curve) | `public/js/charts.js` | ✅ Working |

---

## Honesty labels

The UI never blurs what is real and what is not. Badges appear throughout:

- **`REAL`** — live-fetched historical market data (shows the provider, e.g. `REAL · YAHOO FINANCE`).
- **`SYNTHETIC`** — deterministic generated data used only when a provider is unreachable.
- **`DEMO`** — simulated trade execution with fake money.
- **`BACKTEST`** — hypothetical historical results, not live performance.
- **`ILLUSTRATIVE`** — demo-grade signals (e.g. lexicon sentiment) not meant for decisions.

A persistent **"Not financial advice"** notice and a **"backtests are not guaranteed returns"**
note are always visible.

---

## Risk controls (enforced server-side)

These are **real backend logic** in `server/risk/riskManager.js`, enforced on demo trades — not
just UI decoration. Their live state is shown in the Risk panel.

- **2% risk per trade** — position size is computed from the **ATR-based stop distance**, so no
  single demo trade risks more than 2% of demo equity.
- **ATR stop-loss & take-profit** — attached to every demo position.
- **Daily loss limit** — when cumulative demo loss for the day hits the limit, trading **HALTS**
  automatically.
- **Kill switch** — `POST /api/risk/kill` cancels open demo orders and halts all agents
  immediately (also a button in the UI).

---

## Modes

A mode selector is shown; only DEMO is active in Phase 1.

- **DEMO** — ✅ active now. Simulated execution, real data, real risk logic.
- **PAPER / TESTNET** — 🔒 disabled, labelled *"connect keys in Phase 2."* Will use
  **Alpaca paper** (stocks) and **Binance testnet** (`testnet.binance.vision`, crypto) — both
  free, virtual funds, API-key based.
- **LIVE** — 🔒 locked, labelled *"unlocks after checklist in Phase 3."*

### Canadian broker/exchange facts (reflected in the UI & relevant to later phases)
- **Kraken** (Payward Canada Inc., registered with the OSC/FINTRAC) is the best Canadian-compliant
  **live crypto** path; use trade-only, IP-restricted API keys.
- **Questrade** API order execution is **partner-developers only** — retail clients get
  data/quotes but **cannot** place orders via API.
- **Interactive Brokers Canada** — CIRO rule **DMR 3200** prohibits Canadian residents from
  programmatically submitting orders for **Canadian** products; the paper API works for practice.

---

## Security

- **No API keys anywhere in Phase 1.** Nothing to leak.
- `.env.example` documents that any future keys live **only** in backend env/vault, are
  **trade-only**, are **never** exposed to the frontend, and are **never** logged.
- `server/services/secretsHelper.js` shows the intended pattern: keys would be read from
  `process.env` on the server only (the helper exists but is not used in Phase 1).

---

## API reference

| Method | Endpoint | Purpose |
|---|---|---|
| GET  | `/api/health` | Health + phase/mode |
| GET  | `/api/universe` | Tradable symbol universe |
| GET  | `/api/ohlcv?symbol=AAPL` | Historical candles (labelled real/synthetic) |
| POST | `/api/pipeline/run` | Start a pipeline run (returns a `runId`) |
| GET  | `/api/pipeline/stream/:runId` | **SSE** live pipeline logs + stage results |
| GET  | `/api/pipeline/last` | Last completed pipeline result |
| POST | `/api/research/link` | Ingest an arXiv/SSRN link |
| POST | `/api/research/upload` | Upload a research PDF (`paper` field) |
| POST | `/api/research/clear` | Clear ingested research |
| GET  | `/api/trading/gate/:strategyId` | Approval-gate payload (summary + risk + votes) |
| POST | `/api/trading/approve` | Approve the gated strategy → demo deploy |
| POST | `/api/trading/reject` | Reject (logged) |
| POST | `/api/trading/tick` | Advance the demo price simulation |
| GET  | `/api/trading/positions` | Open demo positions |
| GET  | `/api/risk/` | Current risk/halt state |
| POST | `/api/risk/kill` | Kill switch — cancel demo orders, halt agents |
| POST | `/api/risk/reset` | Reset demo risk state (new session) |
| GET  | `/api/risk/integrations` | Phase 2/3 integration stubs status |
| GET  | `/api/audit` | Append-only audit log |

---

## Knowledge base (KB) integration

A day-trading knowledge base ships with the app at `server/knowledge/` (11 `.md` files plus
`qa_pairs.csv`). `server/services/knowledge.js` indexes them (`kbManifest()`), and agents **cite the
KB by file + line** in the pipeline stream and on strategy cards. The system-prompt persona is kept
as a *reference doc only* (`system_prompt.reference.txt`), not wired into app behaviour.

- `GET /api/market/kb/manifest` → the shipped KB files, topics, QA count and line counts.

## Confluence scoring (7-point checklist)

`server/agents/confluence.js` scores each candidate strategy against the KB's 7-point confluence
checklist (`07_setups_and_confluence_checklist.md`): (1) HTF trend agrees, (2) at a key level,
(3) gamma regime fits, (4) internals confirm, (5) within/breaking the expected move, (6) no
high-impact news in the next 30 min, (7) clear stop with ≥1.5–2:1 R:R. Each check cites the KB.

**Size tier by score:** 5–7 = **full**, 3–4 = **half**, 0–2 = **no trade**. Ranking and consensus
weight the confluence score, and each strategy card shows `x/7`, the per-check detail, and the tier.

## NASDAQ news-watch, market clock & watch loop

- **Market clock** (`server/services/marketClock.js`, `GET /api/market/clock`) reports the ET
  session (CLOSED / PRE-MARKET / OPEN / AFTER-HOURS), sub-phase, and the flatten countdown; a header
  badge polls it.
- **Macro/news** (`server/services/macro.js`) pulls mega-cap moves (NVDA, MSFT, AAPL, AMZN, META,
  GOOGL, AVGO, TSLA), cross-asset context and an econ calendar, each labelled `REAL` or
  `ILLUSTRATIVE`, and flags mega-caps big enough to move NQ.
- **Watch loop** (`server/services/watchLoop.js`) is the "constantly watching" background loop. Its
  cadence adapts to the session (brisk at the open, lazy overnight); it keeps a Live Watch snapshot
  the UI polls (`GET /api/market/watch`) and **audits notable changes** (session flips, bias flips,
  new NQ-mover flags, approaching high-impact windows).

## News guard (market-data-news-guard skill, Phase-1 subset)

Adopts the `market-data-news-guard` skill (`server/knowledge/11_market_data_news_guard.md`) for the
parts that are feasible with **no new API keys, demo/dry-run only**:

- **Config** — an editable `NEWS_GUARD` object in `server/config.js` (American/Asian currencies &
  opens, `minutesAfterNews: 60`, `flattenBufferMinutes: 5`, `failClosed: true`), each field commented.
- **Gate** (`server/services/newsGuard.js`, skill Step 1) — computes a **no-trade window**:
  `window_start = (first red event − flattenBufferMinutes)` … `window_end = (last red event +
  minutesAfterNews)`. Inside it, new demo entries are **HARD-blocked** and a flatten is required. It
  **fails CLOSED**: if the calendar is unavailable, it blocks.
- **Where it's wired as a HARD gate:**
  - `deployStrategy()` (`services/demoTrading.js`) — refuses to open a new demo position inside the
    window *and* refuses when the run's sizing OHLCV is `synthetic` (skill Step 4).
  - The approval gate (`GET /api/trading/gate/:strategyId`) surfaces `newsGuard` + `dataGuard` so you
    see the block **before** approving.
  - The watch loop (`services/watchLoop.js`) calls `enforceFlatten(session, { newsGuard })` and audits
    every window open/close transition.
- **Step-6 decision support** (`services/decisionSupport.js`) — a structured object in the watch
  snapshot (`GET /api/market/watch`) with per-source summaries, disagreements, facts-vs-opinions,
  citations, a confidence value, an explicit **`tradeAllowed: 'YES' | 'NO'`**, and a "not enough
  reliable information" state. The watch panel shows a green/red **TRADE ALLOWED** banner.

> ⚠️ **Honesty caveat — the calendar basis is `ILLUSTRATIVE/APPROXIMATE`.** The only event source is
> the built-in recurring windows in `macro.js` (approx. **08:30 ET** data + **14:00 ET** FOMC), **not a
> real Forex Factory red-folder feed**. The default weekday window is therefore ~**08:25–15:00 ET**
> (intentionally wide / conservative / fail-closed). This is **decision support, not financial advice**,
> and every output/audit entry labels the basis as such. **Deferred** (needs keys/more work): a real
> economic-calendar feed, multi-source news dedupe/credibility/agreement, primary-vs-backup price
> cross-check & staleness, and the **Asian session** (declared in config but **not yet evaluated** —
> `marketClock.js` has no Asian clock).

## Prop-rules engine (demo-enforced)

`server/risk/propRules.js` models the **Tradeify** rule set and enforces it server-side on the DEMO
simulated account (no real orders). It reads the **active account profile**
(`server/services/accounts.js`, SQLite-persisted) for the rule config and the live risk state:

| Rule | Severity | Behaviour |
|------|----------|-----------|
| Trailing max drawdown | **HARD** | Trails the high-water mark; checked in real time vs net-liq (incl. unrealized). Touch ⇒ account FAIL: all demo positions flattened, trading halted. |
| Daily loss limit | **SOFT** | Hitting it ends the day (entries paused until the next session, 6:00 PM ET). Account not failed. |
| Consistency | report | biggest-winning-day ÷ total-net-profit vs the plan cap (Growth 35%, Lightning 20→30%, Select 30% eval / none funded). Reports payout eligibility. |
| 10-second rule | report + flag | Flags sub-10s trades; reports %-of-trades and %-of-profit held >10s. |
| Flatten by 4:45 PM ET | AUTO | The watch loop auto-flattens open demo positions at/after the deadline. |
| No hedging | block | Rejects opening an opposing position in a correlated instrument (NQ/MNQ/QQQ). |

Live status: `GET /api/accounts/rules-status`. The **approval gate** also shows prop-rule pre-checks
(trailing-DD cushion, daily-loss remaining, consistency impact, hard blocks) so approval is informed.

## NinjaTrader / Tradeify integration reality

**Not connected. No credentials stored. No live orders in Phase 1.**

- The Lab runs on a **Linux cloud VM**; **NinjaTrader 8 is a Windows desktop app**, so the Lab
  cannot drive NinjaTrader directly from here.
- Tradeify links to NinjaTrader only through **Tradovate**. The **Tradovate API is available on
  FUNDED accounts only** — not during the evaluation / sim-funded phase.
- During a challenge, automation must use **NinjaTrader ATI** (local `OIF` order-instruction files in
  `Documents\NinjaTrader 8\incoming\`) or a webhook relay (CrossTrade / PitBridge). NT8 has no native
  REST API. ATI/OIF is fire-and-forget with **no built-in prop-rule checks** — so the Lab enforces
  the prop rules itself (demo) *before* any order text is produced.
- **Front-month contract resolver** (`server/integrations/ninjatrader.js`): NQ/MNQ are **quarterly**
  futures (Mar/Jun/Sep/Dec → H/M/U/Z). An OIF naming a **stale/expired** contract will **not fill**,
  so the Lab always resolves and uses the **current front-month** contract (picking the quarter whose
  roll date, ~8 days before the 3rd-Friday expiry, is still ahead) and shows it plus the roll caveat
  in every dry-run preview and in the Accounts UI.
- **Dry-run preview:** `GET /api/accounts/ninjatrader/preview?symbol=NQ` returns labelled OIF text
  (`PLACE` / `CLOSEPOSITION` / `FLATTENEVERYTHING`) for the resolved contract. The UI has a
  **"Preview NinjaTrader order (dry-run)"** button.
- **Later-phase bridge:** a tiny app on the user's Windows PC polls a Lab signal endpoint and writes
  the OIF files locally (or relays a webhook). No live routing happens in Phase 1.

## What Phase 1 does NOT yet do

Being explicit, because honesty is the point of this app:

- ❌ **NinjaTrader / Tradeify are NOT connected.** No broker link, no Tradovate API, no OIF files
  written — the OIF preview is **dry-run text only**, and the front-month resolver is for display.
- ❌ **Prop rules are modelled, not official.** Numbers are modelled from Tradeify's published rules
  *as of Nov 2026* — **verify current rules in the Tradeify Help Center**.

- ❌ **No real orders.** Nothing connects to a broker or exchange for trading. All execution is
  simulated.
- ❌ **No paper/testnet trading.** The PAPER mode is disabled scaffolding only.
- ❌ **No live trading.** LIVE mode is locked scaffolding only.
- ❌ **No real-money risk.** Risk controls act on simulated demo equity.
- ✅ **Durable persistence (added in Phase 1 hardening).** The audit log, approvals, deployments
  and demo positions are stored in a local SQLite database and **survive server restarts**. (It
  is a single-file local DB — not a multi-user/remote database; that is a Phase 2 concern.)
- ❌ **No authentication / multi-user.** Single-user local/demo app.
- ❌ **No Telegram or email alerts.** `risk/alertsStub.js` is a no-op interface stub for Phase 2.
- ❌ **No ML / LLM "AI".** The "agents" are deterministic, inspectable heuristics — intentionally,
  so every decision is explainable and editable. (Real model integration is a later option.)
- ❌ **Sentiment is a demo lexicon**, labelled `ILLUSTRATIVE` — not a production signal.
- ❌ **News guard uses an APPROXIMATE calendar**, not a real Forex Factory red-folder feed. No
  multi-source news dedupe/credibility/agreement, no primary-vs-backup price cross-check/staleness,
  and the **Asian session is declared in config but not evaluated** (no Asian clock). See the
  [News guard](#news-guard-market-data-news-guard-skill-phase-1-subset) section.

---

## Roadmap: Phase 2 & 3

**Phase 2 — Paper / Testnet (not built yet):**
- Wire Alpaca paper (stocks) and Binance testnet (crypto) behind the PAPER mode.
- Read keys from backend env only (pattern already in `secretsHelper.js`).
- Implement the `alertsStub.js` interface (Telegram/email) for fills and risk events.
- Persist state + audit log to a database.

**Phase 3 — Live (not built yet):**
- A pre-flight checklist gate before LIVE unlocks.
- Kraken (Canadian-compliant) for live crypto with trade-only, IP-restricted keys.
- Respect CIRO DMR 3200 (no programmatic orders for Canadian products from IBKR Canada).
- Hard caps, confirmations, and audit on every live action.

---

## Deployment

Deployed on the Abacus supercomputer with a systemd unit (Node server on 127.0.0.1:4178) and an
nginx vhost reverse-proxying a native hostname. Deploy files live in `deploy/` and are symlinked
into `/etc`:

```bash
bash deploy/install.sh
# Public URL: https://ai-trading-lab-demo.abacusai.cloud
```

- `deploy/ai-trading-lab.service` — systemd unit (auto-start, restart on failure).
- `deploy/ai-trading-lab-demo.conf` — nginx vhost (SSE buffering off for the live stream,
  iframe-friendly CSP, short edge cache).
- `deploy/install.sh` — idempotent (re)install, safe to re-run after an image update.

---

## License

MIT © Zachary
