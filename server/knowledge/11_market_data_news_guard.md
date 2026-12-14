---
name: market-data-news-guard
description: Rules for the NQ trading bot's market data and news analysis: scan the whole market, judge everything by its impact on NQ, use multiple cross-checked sources, plus a Forex Factory red-folder no-trade window. Use whenever analyzing market news, picking data sources, or deciding whether a trade is allowed today.
---

# Market Data & News Guard

This skill sets how the AI news-analysis model in the trading bot (AI Trading Strategy Lab: Node/Express, trading NQ futures through NinjaTrader, possibly forex later) gathers market data and news, and when it must not trade.

Goal: decisions based on **accurate, unbiased, up-to-date** information from **several independent sources**, never one default source. The bot looks at **the whole market**, not just Nasdaq-listed companies, and judges everything by **how it affects NQ**, because NQ is what it trades. On high-impact news days, the bot also has to stay **flat** around the release.

Run the steps in order. Step 1 is a gate: if it blocks trading, no new trade is opened, whatever the analysis says.

---

## Step 1: Red folder news check (Forex Factory) — runs first

High-impact news (a "red folder" on the Forex Factory calendar) causes spikes, slippage and fake breakouts. The bot stays out of the market from session open until one hour after the news.

### 1a. Get today's calendar
- Primary: the Forex Factory calendar. Forex Factory has no official API. Use its weekly calendar export (the JSON/XML feed linked from the calendar page) rather than scraping the HTML. Scraping breaks whenever the site changes and may go against its terms of use. Check the export's terms before relying on it.
- Backup/cross-check: an economic calendar API made for code (Finnhub, Trading Economics or FMP). Economic calendar data is often not in free tiers, so check the plan.
- Fetch once at the start of each session and refresh before each new entry, because times and "tentative" events can change.

### 1b. Find qualifying red folder events
An event qualifies when **all** of these are true:
- Impact is **High** (red folder).
- Its currency belongs to a watched market:
  - **American market:** USD
  - **Asian market:** JPY, CNY (AUD and NZD are optional; see config)
- It falls in today's American session or the coming Asian session.

EUR, GBP, CHF and other currencies do **not** trigger this rule.

### 1c. No-trade window
For each market that has at least one qualifying event:

```
window_start = earlier of (that market's session open, first red event time) - flatten_buffer
window_end   = last red event time in that session + 60 minutes
```

Inside the window:
- **Do not enter** any new trade.
- **Have no open trades.** Flatten every position, and cancel working orders, by `window_start`. Do not carry a position into the window.
- Trading can resume only after `window_end`, and only if the other steps pass.

Session opens (convert with real time zones so daylight saving time is handled; never hard-code UTC offsets):
- **American:** 09:30 America/New_York (US cash equity open, which drives NQ)
- **Asian:** 09:00 Asia/Tokyo (Tokyo open, about 19:00 ET in winter and 20:00 ET in summer)

### 1d. Edge cases (choose the safe side)
- **Time listed as "Tentative" or "All Day":** block the whole session for that market.
- **News released before the open** (e.g. 08:30 ET US data): the window runs from the release time to release time + 60 min. Positions must be flat before the release.
- **Several red events:** one window, from the earliest start to the last event + 60 min.
- **Calendar can't be fetched, or primary and backup disagree on whether a red event exists:** treat the day as a red folder day for that market and block it. Missing data never means it's safe.
- **Event rescheduled:** use the newest time, and keep the window covering the old time too if it hasn't passed.

### 1e. Config (keep these editable)
```js
const NEWS_GUARD = {
  americanCurrencies: ['USD'],
  asianCurrencies: ['JPY', 'CNY'],   // add 'AUD', 'NZD' to include Sydney-session news
  americanOpen: { tz: 'America/New_York', time: '09:30' },
  asianOpen:    { tz: 'Asia/Tokyo',       time: '09:00' },
  minutesAfterNews: 60,
  flattenBufferMinutes: 5,
  failClosed: true,                  // no calendar = no trading
};
```

Log every window: the events found, the source, window_start, window_end, and any positions that were flattened.

---

## Step 2: Scan the whole market, then judge everything by its effect on NQ

The bot trades NQ (E-mini Nasdaq-100 futures), but NQ moves on much more than news about Nasdaq-listed companies. Don't limit the news search to Nasdaq tickers. Collect broadly, then filter and score each item by how much it is likely to move NQ.

### 2a. What to watch
- **Macro and rates:** Fed decisions and speakers, CPI/PCE, jobs, GDP, Treasury yields (especially the 10-year). Tech and growth stocks are very sensitive to rates, and rising yields usually weigh on NQ.
- **Nasdaq-100 heavyweights:** a handful of mega-cap stocks make up a large share of the index, so their earnings, guidance and news (e.g. Nvidia, Apple, Microsoft, Amazon, Alphabet, Meta, Broadcom, Tesla) can move NQ alone. Get current weights from the official Nasdaq-100 holdings list, because weights change.
- **Companies outside Nasdaq that affect NQ names:** suppliers, customers and peers listed elsewhere, such as TSMC, ASML and Samsung for chips, and NYSE-listed tech and big cloud customers. Their earnings often move Nasdaq peers.
- **The broader US market:** S&P 500 (ES), Dow, Russell 2000, sector moves and VIX. Broad risk-on or risk-off moves drag NQ along.
- **Global and cross-asset:** overnight Asian and European markets, the US dollar (DXY), USD/JPY (yen carry trades), oil, and bitcoin as a rough risk-appetite gauge. Also geopolitics, tariffs and trade, chip export controls, and regulation or antitrust actions against big tech.
- **Market structure:** index rebalances, options expiration, NQ contract roll dates, holidays and early closes.

### 2b. Translate every item into NQ impact
For each relevant item, record:
- **Channel:** how it reaches NQ (rates, a heavyweight's earnings, sector spillover, broad risk sentiment, dollar/liquidity).
- **Direction:** bullish, bearish or unclear for NQ.
- **Size:** high, medium or low, weighted by how much of the index is exposed. A surprise from a top-weight stock counts far more than one from a small member, and a macro surprise hits the whole index.
- **Timing:** already priced in, happening now, or scheduled (with the time).

Log items with no plausible path to NQ, but leave them out of the signal.

### 2c. Confirm with the market itself
Check whether the market is actually reacting: NQ against ES (is tech leading or lagging?), the 10-year yield, VIX, and the top-weight stocks pre-market. If the news looks bullish but NQ, yields and the heavyweights say otherwise, trust price and lower confidence.

---

## Step 3: Use several sources, each for its own job

Why this matters: models default to Yahoo Finance because it's free, needs no key, fills tutorials and training data, and ranks high in search, not because it's the best. yfinance is unofficial and can break without warning. Its news is shallow, sometimes delayed, and mixes real reporting with SEO and promotional articles. Using Yahoo data to make live trade decisions may also break its terms of service. Yahoo can be **one** source. It must never be the only source or the source of truth.

| Job | Primary | Backup / cross-check |
|---|---|---|
| Prices (NQ) | NinjaTrader / broker data feed | One independent API (e.g. Polygon/Massive, Tiingo, Alpaca); yfinance only as last resort |
| Prices (forex) | Broker's own feed (e.g. OANDA). FX has no single central exchange price | Second FX data API |
| Market news | 2–3 broad feeds covering all US and global markets and macro (not only Nasdaq tickers), e.g. Finnhub, Benzinga, Alpha Vantage News Sentiment | Yahoo Finance as one input |
| Cross-market checks (ES, VIX, Treasury yields, DXY) | NinjaTrader / broker feed for the futures | Second price API; FRED for yields after the fact |
| Company facts | SEC EDGAR (8-K, 10-Q, earnings filings). Free and straight from the company | — |
| Economic data | FRED (official numbers after release; no forecasts) | Economic calendar (Step 1) for forecasts and actuals |
| FX / macro (when trading forex) | Central bank sites: Fed, ECB, BoE, BoJ (statements and meeting schedules) | Wire services (Reuters) for FX news; FXStreet, DailyFX |

Free tiers, pricing and limits change often. Check each provider's current plan before depending on it.

---

## Step 4: Cross-check prices before acting

- Compare the primary price with the backup.
- If they differ by more than the threshold (set per instrument, e.g. a few ticks on NQ), **flag it and don't trade** until they agree.
- Reject stale data. If a quote's timestamp is older than the freshness limit, treat the source as down.
- Never trade on synthetic, placeholder or fallback data.

---

## Step 5: Clean the news so it's fair and current

1. **Remove duplicates.** The same Reuters or AP story is often reposted on many sites. Group near-identical headlines and count the story once, or the bot will think it's bigger news than it is.
2. **Weight by credibility:**
   - Highest: SEC filings, central bank statements, official data releases (EDGAR, FRED, Fed/BoJ etc.)
   - High: wire services (Reuters, AP, Bloomberg via feeds)
   - Medium: established financial outlets
   - Low: promotional or SEO content (e.g. Motley Fool, Zacks-style pieces, "stocks to buy" lists)
   - Flag: company press releases. They are primary but they are the company's own spin.
3. **Check freshness.** Drop items older than the cutoff. Store both the publish time and the time the bot received the item.
4. **Require agreement.** Act on a sentiment signal only when several independent sources point the same way. A single source, or copies of the same story, is not agreement.

---

## Step 6: How the AI model must write its analysis

The news model is told to:
- Summarize what **each source** says **separately** before combining anything.
- Point out where sources **disagree**.
- Keep **facts** (numbers, filings, released data) separate from **opinion** (analyst views, commentary).
- Cite the source for every claim.
- Give a **confidence score**, and lower it when sources are few, old, low-credibility or conflicting.
- Say "not enough reliable information" instead of guessing.
- Finish with a **net NQ view**: overall direction, the 2–3 main drivers with their channel and size, and a confidence score.

Example output shape:
```
Red folder status: American BLOCKED 08:25–09:30 ET (USD CPI 08:30) | Asian clear
Sources used: Finnhub, Benzinga, Reuters (via feed), EDGAR
Facts: ... [source]
Opinions: ... [source]
Disagreements: ...
NQ drivers: 10-yr yield up after hot CPI (rates, high) | ASML guidance cut (chip peers, medium) | NVDA flat pre-market (heavyweight, low)
NQ view: bearish | Agreement: 3/3 independent | Confidence: 0.72
Trade allowed: NO (inside news window)
```

---

## Step 7: Log everything

For each decision, save the sources queried and what each returned, any price disagreements, the red folder windows, the model's summary and score, and the final trade or no-trade. In backtesting, this shows which sources actually predicted moves and which were noise, so weak sources can be dropped.

---

## Limits to keep in mind

No set of sources catches everything. Surprise headlines, a central banker's off-the-cuff remarks and weekend geopolitical events will still get through. The news guard and multi-source checks reduce risk; they don't replace hard risk limits (max loss, position size, prop-firm drawdown rules). This is a decision-support tool, not financial advice.
