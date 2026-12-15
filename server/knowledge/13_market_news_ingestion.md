# Market-News Ingestion Engine — Layer 1 (Phase A)

> **Honesty:** Keyless live sources produce **REAL** data. Keyed sources (Finnhub,
> Marketaux, Alpha Vantage NEWS_SENTIMENT, FRED) are **ADAPTER_PENDING** — the
> adapters are written but stay inert (no network call, no key) until an API key
> is configured. Nothing here is **financial advice**; this is an upstream
> data-ingestion stage only.

This milestone builds **Layer 1** — the always-on market-news-ingestion engine
that feeds clean, normalized, scored data to the (future) learning layer. The
flow is strictly one-way: **ingest → clean data → learning**. These routes and
tables never touch trading or gate behavior.

## 1. What it does

An **in-process polling loop** (`server/services/ingestionEngine.js`) runs
*alongside* the watch loop (`watchLoop.js`), not as a platform scheduled task
(those are hourly-minimum, so a sub-minute "always-on" cadence is impossible as a
scheduled task). Each cycle:

1. Runs every **keyless** adapter + every **keyed** adapter concurrently. No
   adapter throws — a failure returns `{status:'down', items:[]}`, so one bad host
   never breaks a cycle (**fail closed**).
2. Persists the **raw payload** per source (30-day retention, for provenance).
3. Runs items through the **processing pipeline** (`newsProcessing.js`).
4. Persists **normalized / deduped / scored** items.
5. Computes per-source status + `feed_ok` and writes a **heartbeat** health row.
6. **Prunes** retention windows and schedules the next cycle.

## 2. Cadence (selectable, in `server/config.js` → `INGESTION`)

`INGESTION.cadence` selects the interval from `INGESTION.cadenceMs`:

| key | interval |
|-----|----------|
| `always-on` | ~60s (shortest the SKILL targets; never faster) |
| `15m` / `30m` / `45m` / `60m` / `120m` | fixed minutes |

- **Default:** `30m` (conservative — respects free-tier limits and shared-IP
  network protections).
- Override at runtime with env `INGESTION_CADENCE` (e.g. `always-on`), or disable
  the whole engine with `INGESTION_ENABLED=0`.
- A slow cycle never overlaps the next one (`overlap_skipped` is logged).

## 3. Sources

**Keyless (live, REAL)** — `server/services/ingest/keylessAdapters.js`:
GDELT DOC 2.0, central-bank RSS (Fed, ECB, BoE, BoJ), BLS, BEA, **SEC EDGAR**
(requires a descriptive User-Agent with a contact email —
`AI Trading Strategy Lab (zmorris462@gmail.com)`), Federal Register, OFAC, BIS,
the already-wired **Forex Factory** calendar export (reused, not reimplemented),
and **Yahoo Finance** as an *extra* input only.

**Keyed (ADAPTER_PENDING until a key is set)** —
`server/services/ingest/keyedAdapters.js`: Finnhub, Marketaux (100/day), Alpha
Vantage NEWS_SENTIMENT (25/day), FRED. With no key they return
`{status:'ADAPTER_PENDING', items:[]}` and make **no network call**. Free-tier
daily quotas are enforced by a simple per-UTC-day counter so they can't blow the
quota the moment a key arrives.

> Per the SKILL, **NewsAPI / NewsData.io free tiers are NOT used** for live data.

## 4. Processing pipeline (`server/services/newsProcessing.js`)

Every cycle, each raw item is:

- **UTC-normalized** (`published_at` + `received_at` as UTC ISO).
- **Dropped if older than 24h.**
- **Deduped** — merged when the URL matches, or headline similarity **> 0.85**
  within a **2-hour** window (char-trigram Dice coefficient). Cross-cycle copies
  merge because the dedupe pool is seeded with the last 2h of stored items.
  Duplicates bump `duplicate_count` and union the `sources` list.
- **Credibility-tiered** via `sourceRegistry` (official / wire / established /
  low / company).
- **NQ-classified** — a relevance score + channel tags (rates, usd, risk, tech,
  energy, geopolitics…) + tickers.
- **Scored** with a rule-based **impact score (0–1)** =
  `credibility × relevance × recency × event-type`.

## 5. Persistence (`server/store/db.js`, idempotent)

| table | purpose | retention |
|-------|---------|-----------|
| `raw_payloads` | raw source responses (provenance / backtest) | **30 days** |
| `news_items` | normalized, deduped, scored items (labelled) | **24 hours** |
| `ingestion_health` | per-cycle heartbeat + per-source status | last N rows |

`pruneIngestion()` runs every cycle to enforce the windows.

## 6. Health / heartbeat + `feed_ok` (fail closed)

A health row is written every cycle. **A heartbeat older than 5 minutes ⇒ the
feed is considered DOWN**, regardless of the stored flag (the status route
overrides `feed_ok` to `false` when the heartbeat is stale).

`feed_ok = false` when **(Finnhub AND GDELT are both down) OR the calendar export
failed.** Because Finnhub is `ADAPTER_PENDING` without a key (treated here as "not
healthy"), the live feed currently leans on **GDELT + the Forex Factory calendar**:
if either of those fails, the engine fails closed (`feed_ok=false`).

A source is only reported **`down`** after `INGESTION.downAfterFailures` (3)
consecutive failed cycles — a single transient blip shows as `degraded`, not down.

**Weekend data is collected and labelled** (`weekend:true`) even though nothing
trades overnight.

## 7. Read-only routes (`server/routes/ingestion.js`)

- `GET /api/ingestion/status` — running state, cadence, heartbeat + staleness,
  `feed_ok`, per-source status, stats, item/raw counts, keyed quotas, honesty
  labels.
- `GET /api/ingestion/items?channel=&limit=` — recent normalized items (newest
  first), optionally filtered by NQ channel. Each item keeps its honesty label.

Both include a `"Not financial advice."` disclaimer. Neither changes any
trading/gate behavior.

## 8. Honesty labels used

`REAL` (live keyless), `ADAPTER_PENDING` (keyed, no key), `ILLUSTRATIVE`
(hand-seeded placeholders in the source registry — these produce no data).

## 9. What remains

- **Keyed adapters** go live automatically once the relevant API keys are set in
  the environment (`FINNHUB_API_KEY`, `MARKETAUX_API_KEY`, `ALPHAVANTAGE_API_KEY`,
  `FRED_API_KEY`).
- **Layer 2** (cross-input interaction *refinement* / learning) consumes this
  clean data — built separately; this layer does not modify it.
