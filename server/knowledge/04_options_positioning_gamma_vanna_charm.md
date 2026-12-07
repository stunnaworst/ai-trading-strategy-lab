# Options-Derived Positioning: Gamma (GEX), Vanna, Charm (Day Trading Knowledge Base)
Last researched: November 2026. Educational, not financial advice.

## Why options positioning matters now
- 0DTE (zero days to expiration) options make up roughly 60-66% of all SPX options volume. Cboe reported a record 66.2% share in July 2026.
- Dealer hedging of these options materially affects intraday index behavior.

## Core mechanism
- Market makers (dealers) take the other side of customer options trades, then hedge with stock or futures to stay delta-neutral.
- When price, implied volatility or time changes, the options' deltas change and dealers must re-hedge. Those forced hedging flows move price.

## Gamma and Gamma Exposure (GEX)
- Gamma: how fast an option's delta changes for a $1 move in the underlying.
- GEX: the estimated dollar value of stock dealers must buy or sell per 1% move in the underlying to stay hedged, aggregated across all strikes and expirations.

## Gamma regimes
- Positive gamma regime (dealers net long gamma): dealers sell into rallies and buy dips. Volatility is suppressed, price mean-reverts, ranges and pinning are common. Strategy: fade extremes.
- Negative gamma regime (dealers net short gamma): dealers buy rallies and sell dips. Volatility is amplified and trends extend. Strategy: trade momentum, widen stops, reduce size.

## Key GEX levels
- Zero Gamma / Gamma Flip: the price where net dealer gamma changes sign. Above it, the calmer regime; below it, the volatile regime. The single most-watched GEX level. Volatility often expands right as price crosses it.
- Volatility Trigger (SpotGamma proprietary): derived from the distribution of gamma; often sits slightly above Zero Gamma and acts as an earlier warning / last support above the Put Wall.
- Call Wall: the strike with the largest call gamma concentration. Often acts as resistance or a ceiling.
- Put Wall: the strike with the largest put gamma concentration. Often acts as support. A break below can accelerate selling because dealers must sell to re-hedge.
- Absolute Gamma Strike: the strike with the most total gamma; when it lines up with a wall, that strike carries extra significance.
- Wall migration: when a Call Wall or Put Wall moves to a new strike, the expected range is repricing, often before price shows it.
- Pinning: into expiration, price tends to gravitate toward large near-the-money strikes.

## Writing a gamma thesis
Write one sentence before trading. Examples:
- "Positive gamma, flip 65 points below, call wall 30 above -> range fade."
- "Negative gamma, flip just above, put wall 80 below -> sell rallies into resistance."
If you cannot write the thesis in one sentence, do not trade.

## GEX caveats
- GEX is a model estimate based on assumptions about which side dealers are on. Different vendors publish different levels, and flip levels can jump.
- Treat levels as zones and confirm with price action.
- 0DTE positions open and close the same day, so a morning map can be invalidated intraday.
- Free levels computed from raw open interest treat every contract equally; paid, positioning-aware models are more refined.
- If VIX moves more than 10% intraday, re-check the levels.

## Vanna
- Vanna: how an option's delta changes when implied volatility (IV) changes.
- When IV/VIX falls (for example after FOMC, CPI, or after a selloff calms), dealers buy back hedges, supporting a "vol-crush rally."
- When IV spikes, the reverse can fuel selling.
- Vanna matters most for longer-dated options; it is minor on 0DTE.

## Charm
- Charm: how an option's delta changes as time passes (delta decay). In-the-money options drift toward delta 1; out-of-the-money toward 0.
- Strongest near expiration and on 0DTE, driving afternoon drifts and end-of-day pins.

## Expiration calendar effects
- Daily 0DTE expirations: gamma and charm effects strongest in the last 1-2 hours.
- Weekly expirations.
- Monthly OPEX: third Friday of each month. Supportive vanna/charm flows often build into OPEX during calm, falling-volatility markets, followed by a "window of weakness" after OPEX when those positions roll off.
- Quarterly OPEX ("triple witching"): March, June, September, December; the biggest roll-off.
- VIX expiration: a Wednesday about 30 days before the next month's SPX OPEX.
- Before major events (FOMC, CPI, NFP, big earnings): negative gamma going into an event raises the odds of a large realized move.

## Other exposures
- DEX (delta exposure): net directional dealer exposure.
- Vomma: sensitivity of vega to volatility; matters in volatility spikes.

## Converting SPX levels
- SPY levels: SPX level divided by about 10 (check the actual SPX/SPY ratio that day).
- ES futures levels: add the current ES-minus-SPX spread.
