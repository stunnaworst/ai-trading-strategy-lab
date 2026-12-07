# How to Use Each Tool (Day Trading Knowledge Base)
Last researched: November 2026. Educational, not financial advice.

## Recommended free starter stack
Thinkorswim or TradingView + SpotGamma free SPX gamma chart + VIX Central + Forex Factory. This covers most of the framework at no cost. Pay for gamma or flow services only after consistently using those levels.

## Forex Factory (economic calendar, free)
1. Go to forexfactory.com -> Calendar.
2. Set your timezone in settings; filter to USD and red (high-impact) events.
3. Every Sunday, list the week's red events (CPI, PPI, NFP, FOMC, PCE, GDP, retail sales, jobless claims).
4. Compare Forecast vs Previous; after release, check Actual. The surprise drives the move.

## CME FedWatch (free)
- Shows probabilities for each upcoming Fed meeting. Big odds changes after data mean the data mattered.

## TradingView (charts, levels, breadth)
Setup:
1. Layout with SPY or ES on Daily / 1-hour / 5-minute (multiple charts need a paid plan).
2. Indicators: VWAP, 9 and 20 EMA, 50 and 200 SMA (daily), Volume, Volume Profile (Visible Range or Session), ATR(14).
3. Breadth symbols: USI:TICK, USI:ADD, USI:VOLD, USI:TRIN. Put TICK on a 1-minute chart with lines at +/-600 and +/-1000.
4. Watchlist: SPY, QQQ, IWM, ES1!, NQ1!, VIX, DXY, US10Y and the mega-caps.
5. Set alerts on key levels (right-click a line -> Add alert).
Top-down analysis:
1. Weekly/Daily: lines at major swing highs/lows and round numbers; trend versus 50/200 SMA.
2. 1H/4H: current range or channel; most recent break of structure.
3. 5m/15m: prior-day high/low/close, premarket high/low, opening range, VWAP.
4. Volume Profile: POC and value area high/low.
Practice: Bar Replay to replay past sessions.

## Thinkorswim (Schwab) (volatility, expected move, options, scanning)
- Expected move: Trade tab -> Option Chain -> expand an expiration; the +/- dollar figure on the series header is the expected move by that expiration.
- Market Maker Move (MMM): shown at the top right of Trade -> All Products when front-expiration IV exceeds the next expiration's (usually before earnings/events).
- Analyze -> Earnings: past earnings moves versus implied moves.
- IV Percentile watchlist column: is volatility cheap or expensive?
- Probability of Expiring Cone chart study: visual expected-move cone.
- Stock Hacker (Scan tab): real-time gap and volume scans.
- thinkOnDemand: replay past days. paperMoney: paper trading with real data.

## SpotGamma (gamma levels)
- Free: spotgamma.com -> Free Tools -> SPX Gamma Exposure chart, plus the "SPX GEX levels today" page updated each morning before the open with Call Wall, Put Wall and Zero Gamma.
- Free levels use raw open interest; paid plans add positioning-aware levels, the Volatility Trigger, the daily Founder's Note, and live intraday tools (HIRO, TRACE).
5-minute morning routine:
1. Is net gamma positive or negative at the current price?
2. Where are Call Wall, Put Wall and Zero Gamma relative to price?
3. Write a one-sentence thesis.
4. Convert to SPY (divide by about 10) or ES (add the ES-SPX spread).
Rules: fade toward the Call Wall and buy dips near the Put Wall in positive gamma; a break below the Put Wall removes support; watch for wall migrations; re-check after a >10% VIX move.

## FlashAlpha (free tier)
- GEX, gamma flip, call/put walls for individual stocks and ETFs. Use to check whether a stock you trade has its own gamma walls.

## Other gamma / vanna / charm services (paid)
- Volland (vol.land) for vanna and charm charts; MenthorQ; Unusual Whales.

## Cboe and VIX Central (volatility)
- Cboe.com: VIX, VIX1D, VVIX data.
- vixcentral.com: VIX futures curve (contango vs backwardation).

## Finviz (finding stocks in play)
Pre-market gap scan:
- Price > $5, Average Volume > 500K, Relative Volume > 1.5-2.
- Gap Up > 3-4% (or Gap Down for shorts).
- Optional: Float < 50M for faster (riskier) movers.
- Check each result's news; no catalyst = skip.
Other uses: home page breadth snapshot, Maps (sector heat map), Groups (sector performance/rotation), Insider tab.
Limitation: free Finviz is delayed and not streaming; build the list there, monitor in TradingView or Thinkorswim.

## Flow tools (optional, paid)
- Unusual Whales, Cheddar Flow, BlackBox Stocks: look for large sweeps with volume > open interest, at the ask, near-dated. Clue, not signal.
- Dark pool prints: block prices that may act as support/resistance.

## Order flow (advanced, paid)
- Bookmap, Sierra Chart, ATAS, Jigsaw: footprint, cumulative delta, DOM. Mostly for active futures traders.

## Positioning reports
- CFTC Commitments of Traders: weekly futures positioning.
