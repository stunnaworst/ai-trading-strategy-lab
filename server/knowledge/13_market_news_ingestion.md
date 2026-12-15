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
  labels, **`lastBackfill`** (last historical-backfill summary, see §9), and
  **`counts.historyItems` / `historyBySource`**.
- `GET /api/ingestion/items?channel=&limit=` — recent (24h) normalized REALTIME
  items, newest first, optionally filtered by NQ channel. Each keeps its label.
- `GET /api/ingestion/items?origin=historical&from=&to=&source=&channel=&limit=`
  — serves the **HISTORICAL_BACKFILL** table instead of the realtime feed
  (`?history=1` is an alias). Optional ISO `from`/`to` publishedAt range,
  `source` (`gdelt|edgar|fedreg|fred`), channel, limit (≤1000). The realtime view
  is **never** polluted by year-old rows unless `origin=historical` is requested.
- `POST /api/ingestion/backfill` — guarded trigger (see §9).

Both include a `"Not financial advice."` disclaimer. Neither changes any
trading/gate behavior.

## 8. Honesty labels used

`REAL` (live keyless + keyed), `ADAPTER_PENDING` (keyed, no key), `ILLUSTRATIVE`
(hand-seeded placeholders — produce no data), `HISTORICAL_BACKFILL` (one-off
historical pull, stored separately — see §9).

### Keyed adapters — current status (keys bridged via `server/.env.ingestion`)

Keys are loaded from `/home/ubuntu/.config/abacusai_auth_secrets.json` (service
"market news api keys") into a git-ignored, `0600` env file by
`server/scripts/write-env-file.mjs`, which the systemd unit loads via
`EnvironmentFile=`. **No secret value is ever printed, logged, or committed.**

- `finnhub_news` → **ok** (REAL).
- `marketaux_news` → **ok** (REAL; 100 req/day quota enforced).
- `fred_api` → **ok** (REAL; generous quota).
- `alpha_vantage_news_sentiment` → **degraded** — `NEWS_SENTIMENT` is now a
  **PREMIUM** endpoint; the free tier returns an `Information: "...premium
  endpoint..."` notice. The key is valid but this endpoint is unavailable on the
  free tier. Surfaced as a clean `degraded` note (not a generic failure).

## 9. Historical backfill (`HISTORICAL_BACKFILL`)

One-off, **on-demand** pull of roughly the past 365 days, fully isolated from the
realtime poller. Lives in `server/services/ingest/backfill.js` (`runBackfill()`).

**Isolation / honesty guarantees**

- Never runs on boot and is **not** part of the polling cycle; it does not trip
  the 5-minute heartbeat or block the realtime loop.
- Writes **only** to the `news_items_history` table (origin + honesty label both
  `HISTORICAL_BACKFILL`). Exempt from the realtime 24h-drop rule.
- **Idempotent**: each item id is a stable `sha1(url|headline)` and
  `saveHistoryItem()` upserts on id, so re-running never creates duplicate rows.
- **Dedupes against realtime** (`newsItemExists`) and within the run, so a row
  that is already live is counted as a dedupe, not re-stored.
- **Fails closed**: a source that errors/rate-limits is marked partial in the
  summary; `runBackfill` never throws and never retry-loops.

**Sources backfilled (real date-range APIs on the free tier)**

| key | source | history mechanism |
|-----|--------|-------------------|
| `gdelt`  | GDELT DOC 2.0 | `startdatetime`/`enddatetime`, chunked into ~monthly windows, `maxrecords=250`, `sort=datedesc`. **≥6s between requests** (GDELT asks for ≤1 req/5s); on an HTTP 429 / "please limit requests" body it backs off once then stops (partial). |
| `edgar`  | SEC EDGAR full-text search (`efts.sec.gov`) | date-ranged 8-K filings, paginated via `from=`. Keeps the exact contact UA `AI Trading Strategy Lab (zmorris462@gmail.com)`. |
| `fedreg` | Federal Register JSON | `conditions[publication_date][gte]/[lte]`, paginated `per_page=100`. Also covers **OFAC + BIS** (they publish there). |
| `fred`   | FRED (keyed) | `observations` with `observation_start`/`observation_end` for `DGS10`, `DFF`, `CPIAUCSL`, `UNRATE`. Underlying data is REAL official data; rows are still tagged `HISTORICAL_BACKFILL`. Skipped (not fabricated) if no `FRED_API_KEY`. |

**Sources SKIPPED for backfill (reported, NOT fabricated)**

- **Alpha Vantage** `NEWS_SENTIMENT` — premium endpoint, unavailable on free tier.
- **Marketaux** — free tier serves recent/realtime only (no deep history);
  skipped to avoid fabrication and protect the 100/day quota.
- **Finnhub** — free company-news is realtime/this-week only.
- **Forex Factory** — this-week calendar only on the free scrape.
- **Central-bank / BLS / BEA / Yahoo RSS** — latest items only, no archive.

The run summary lists every skipped source with its reason.

**Caps / quotas**

- `maxPerSource` caps rows per source (default **2000**, configurable). A year of
  GDELT can be large; the cap + windowing keep the DB bounded. The summary flags
  `capped:true` when a source hit its cap.
- Keyed-quota protection is unchanged; FRED has no daily cap, AV is premium
  (skipped), Marketaux/Finnhub are not used by backfill.

**Triggers (never automatic on boot)**

- CLI: `node server/scripts/backfill.js [--days=365] [--sources=gdelt,edgar,fedreg,fred] [--sinceDays=N] [--untilDays=N] [--maxPerSource=2000]`
- Route: `POST /api/ingestion/backfill` with optional JSON body
  `{days, sources, sinceDays, untilDays, maxPerSource}`. **Guarded**: returns
  HTTP 409 if a backfill is already running; otherwise runs in the background and
  returns `202` with an accepted-job summary. Poll `GET /api/ingestion/status`
  (`lastBackfill`) for the result.

The last run summary (`setMeta('last_backfill')`) records window, per-source
counts (inserted/updated/deduped/windows/capped/error), skipped sources +
reasons, and totals.

## 10. What remains

- **Keyed adapters** are now **live** (keys bridged — see §8). Finnhub, Marketaux
  and FRED return REAL data; Alpha Vantage `NEWS_SENTIMENT` is `degraded`
  (premium endpoint — see §8).
- **Full year-long backfill** is available on demand via the CLI or
  `POST /api/ingestion/backfill`; only short test windows have been run so far to
  respect the GDELT rate limit (the full run is intentionally not auto-triggered).
- **Layer 2** (cross-input interaction *refinement* / learning) consumes this
  clean data (realtime + `HISTORICAL_BACKFILL`) — built separately; this layer
  does not modify it.
