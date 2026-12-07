# Volatility, Sentiment, Market Breadth and Flow (Day Trading Knowledge Base)
Last researched: November 2026. Educational, not financial advice.

## Volatility gauges
- VIX: 30-day implied volatility of the S&P 500. Rough zones: below 15 calm, 15-20 normal, 20-30 elevated, above 30 stress.
- Rising VIX with falling SPX is normal fear. Rising VIX together with rising SPX is a warning sign.
- Rule of 16: VIX divided by 16 approximates the expected daily % move of SPX over the next 30 days.
- VIX1D: 1-day implied volatility for SPX. VIX1D divided by 16 approximates the expected % range for today (VIX1D 16 -> about 1%).
- VVIX: the volatility of VIX. Spikes signal hedging demand; VVIX rising while VIX is still low is an early warning.
- VIX term structure (see VIX Central):
  - Contango (front-month futures below later months, upward slope): normal, calm markets.
  - Backwardation (front month above later months): stress or panic. Often near short-term bottoms, but wait for it to start flipping back before buying.

## Expected move
- Expected move is the range the options market prices by a given expiration.
- Rule of thumb: expected move is about 85% of the at-the-money straddle price (approximately one standard deviation).
- Thinkorswim shows it as the +/- dollar number on each expiration's header in the option chain. The Market Maker Move (MMM) appears when the front expiration's IV exceeds the next expiration's, usually before earnings or events. Example: stock at $216.88 with MMM +/-16.74 means the market prices a range of about $200 to $233.
- Using it: inside the range is normal. At the edge, price is stretched (fade it in positive gamma). Breaking out of the range on volume is unusual (follow it in negative gamma).

## Other sentiment measures
- Skew: how expensive puts are versus calls. Steep put skew means strong demand for protection.
- Put/call ratios: extreme readings are contrarian (very high = fear, potential bounce).
- IV rank / IV percentile: whether implied volatility is cheap or expensive relative to its past year.

## Market internals (breadth) for intraday trading
- $TICK (NYSE): number of stocks on an uptick minus downticks. +1000 or -1000 = buy or sell programs. Signal zone about +/-600, strong about +/-1000.
- $ADD: advancing minus declining issues. Signal about +/-1000, strong about +/-2000.
- $VOLD: up volume minus down volume. Signal about +/-500 million, strong about +/-1 billion.
- $TRIN (Arms Index): volume-weighted breadth, inverse. Below 1 is bullish; above 1 is bearish.
- TradingView symbols: USI:TICK, USI:ADD, USI:VOLD, USI:TRIN.

## How to read internals
- Internals are a confirmation tool. First identify the key price level, then check whether TICK, ADD and VOLD confirm or diverge from the price move.
- ADD trending one direction all day (for example +1500 and rising) suggests a trend day; do not fade it.
- ADD chopping around zero suggests a range day; fade extremes.
- Repeated TICK extremes in one direction confirm a trend. A single TICK extreme at the edge of a range can be a fade signal.
- Divergence: the index makes a new high but ADD/VOLD do not -> weak move, watch for reversal. If ES ranges while ADD and VOLD trend up steadily, an upside breakout is more likely.

## Sector and leadership
- Tech and semiconductors leading = risk-on. Utilities and consumer staples leading = defensive.
- A handful of mega-caps drive SPX and NQ: NVDA, MSFT, AAPL, AMZN, META, GOOGL, AVGO, TSLA.

## Flow and positioning data
- Unusual options activity / options flow: large sweeps (aggressive orders across exchanges) and blocks, especially where volume exceeds open interest, at the ask, in near-dated options. Noisy; many are hedges, so treat as a clue, not a signal.
- Dark pool / block prints: large off-exchange trades. Prices where size traded can act as support/resistance later.
- Short interest and days-to-cover: fuel for short squeezes.
- CFTC Commitments of Traders (COT): weekly futures positioning, big-picture.
- CTA / systematic trend-follower positioning estimates: these funds buy or sell at known trigger levels.
- Volatility-control and risk-parity funds deleverage when realized volatility rises.
- Corporate buybacks: blackout windows around earnings remove a supportive bid.
- Month-end and quarter-end rebalancing: pensions rebalance between stocks and bonds.
