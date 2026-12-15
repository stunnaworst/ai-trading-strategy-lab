# Cross-Input Interaction Learning — FOUNDATION (seed) layer

> **Honesty:** Everything in this foundation is **ILLUSTRATIVE/DEMO domain
> knowledge (priors)**, not measured market data. The one exception is the Forex
> Factory calendar, which is **REAL**. This is a data/knowledge map, **not
> financial advice.**

This milestone builds the **seed layer** the future cross-input learning engine
will reason over. It deliberately does **not** build the market-news ingestion
engine, any source adapters, or any ML training — only the knowledge priors and
data structures.

## 1. Source registry (`server/services/sourceRegistry.js`)

A hand-curated catalog of the news / macro / geopolitics sources the future
engine will poll, aligned with the `market-news-ingestion` skill. Each entry has
structured metadata: `{id, name, category, url, auth, credibilityTier,
cadenceHint, coverage, honestyLabel, notes}`.

- **Credibility tiers:** `official | wire | established | low | company`.
- **Honesty labels:**
  - `REAL` — a live adapter already exists (today: **only Forex Factory**).
  - `ADAPTER_PENDING` — a real free/keyed source we intend to pull, adapter not built (marked *adapter pending / key required* for keyed ones: Finnhub, Marketaux, Alpha Vantage NEWS_SENTIMENT, FRED).
  - `ILLUSTRATIVE` — a placeholder for a class of source with no keyless feed (**wire geopolitics** — produces no data).
- **Categories:** market news (Forex Factory, Yahoo Finance, GDELT, Finnhub,
  Marketaux, Alpha Vantage), macro/central-bank (Fed, ECB, BoE, BoJ RSS; BLS,
  BEA; FRED; SEC EDGAR; Federal Register/OFAC/BIS), geopolitics (GDELT
  events/tone; OFAC/BIS/Federal Register sanctions; central-bank policy lens;
  illustrative wire placeholder).
- **SEC EDGAR note:** keyless, **but requires a descriptive `User-Agent` header
  with a contact email** and ≤10 req/s — the future adapter must send it or SEC
  returns 403.

## 2. Relationship graph (`server/services/relationshipGraph.js` + `relationshipGraphSeed.js`)

Hand-seeded **ILLUSTRATIVE priors** of how instruments affect each other. Every
edge is labelled `ILLUSTRATIVE_PRIOR` and carries
`{from, to, direction, strengthPrior (0–1), relation, rationale, label}`.
`direction` ∈ `positive | inverse | lead-lag`.

Coverage: index-future interrelations (NQ/ES/YM/RTY); intermarket links
(DXY↔equities, US10Y↔NQ inverse, VIX↔equities inverse, WTI↔energy, Gold↔USD,
USD/CAD↔oil); sector ETFs (XLK/SMH↔NQ); mega-cap → index influence
(AAPL/MSFT/NVDA weight on NQ, NVDA↔SMH).

**Query helpers:** `getRelated(instrument)` (all touching edges, oriented),
`getPeers(instrument)` (same-class siblings + peer edges), `getDrivers(instrument)`
(things that move it). This lets the engine ask *"what moves NQ and what should I
watch?"*

## 3. Monitoring scaffold (`server/services/crossInputMonitor.js`)

`buildCrossInputWatchlist({focus='NQ', newsGuard})` pairs the graph with the
source registry: for the focus instrument it returns a labelled **watchlist** of
related instruments, each with the **news channels/sources** to monitor and a
**rule-based `interactionScore` placeholder** =
`credibility × relevance × recency × directionPrior` (all 0–1). The `recency`
factor is a warming-up placeholder, nudged up when a news-guard window is active.

- Stamps: `"LEARNING: WARMING UP — based on seeded priors, not observed history"`.
- **Reuses** the watch-loop news-guard snapshot (no refetch).
- **Fails closed**: unknown focus or any error → safe, labelled empty watchlist,
  never throws, never fabricates data.

## 4. Read-only route

`GET /api/research/cross-input?focus=NQ` returns the monitor output + source and
graph summaries + persistence counts, with full honesty labels. It does **not**
change any trading/gate behavior.

## 5. Persistence groundwork (`server/store/db.js`)

- `relationship_edges` — stores the ILLUSTRATIVE priors, **idempotently seeded**
  on every boot (upsert on `from,to,direction`).
- `interaction_observations` — empty table where the **future** engine will
  append REAL observed co-moves (nothing writes here in this milestone).

## Left for the future engine

Source adapters + polling/health, dedup/normalization, real article recency,
turning `interactionScore` into a measured value, and writing
`interaction_observations` from observed market/news co-moves.
