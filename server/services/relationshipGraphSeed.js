// =============================================================================
//  relationshipGraphSeed.js — HAND-SEEDED, ILLUSTRATIVE priors describing how
//  instruments affect each other. This is DOMAIN KNOWLEDGE, not measured data.
//
//  ⚠️ EVERY edge is labelled 'ILLUSTRATIVE_PRIOR'. The strengthPrior values are
//     a human's rough belief (0..1), NOT observed correlations. The future
//     learning engine will APPEND observed-interaction records alongside these
//     seeds and may override them; until then, treat all of this as priors.
//     Not financial advice.
//
//  Nodes = instruments the NQ-focused bot cares about. Edges are DIRECTED
//  ({from -> to}) with:
//     direction     : 'positive' | 'inverse' | 'lead-lag'
//                       positive  = tend to move the same way
//                       inverse   = tend to move opposite ways
//                       lead-lag  = `from` tends to lead `to` (timing edge)
//     strengthPrior : 0..1 rough belief in how tightly they co-move
//     relation      : 'peer' | 'constituent' | 'intermarket' | 'sector'
//                       (used by the query helpers to answer "drivers" vs "peers")
//     rationale     : plain-English why
//     label         : always 'ILLUSTRATIVE_PRIOR'
// =============================================================================

export const EDGE_LABEL = 'ILLUSTRATIVE_PRIOR';

/**
 * Instrument nodes. `class` groups peers; `name` is human-readable.
 * These symbols are conceptual (futures roots, indices, ETFs, mega-caps) — they
 * are NOT all in the tradeable Phase-1 universe (which is NASDAQ equities/ETFs).
 */
export const INSTRUMENTS = [
  // US equity index futures (full-size)
  { symbol: 'NQ', name: 'E-mini Nasdaq-100 future', class: 'index_future' },
  { symbol: 'ES', name: 'E-mini S&P 500 future', class: 'index_future' },
  { symbol: 'YM', name: 'E-mini Dow future', class: 'index_future' },
  { symbol: 'RTY', name: 'E-mini Russell 2000 future', class: 'index_future' },
  // Micro E-mini index futures. `parent` links each micro to its full-size
  // contract: a micro trades on the SAME underlying index at 1/10 the multiplier,
  // so it tracks its parent tick-for-tick and SHARES the parent's drivers. The
  // graph inherits the parent's intermarket drivers for a micro focus.
  { symbol: 'MES', name: 'Micro E-mini S&P 500 future', class: 'index_future', parent: 'ES' },
  { symbol: 'MNQ', name: 'Micro E-mini Nasdaq-100 future', class: 'index_future', parent: 'NQ' },
  { symbol: 'MYM', name: 'Micro E-mini Dow future', class: 'index_future', parent: 'YM' },
  { symbol: 'M2K', name: 'Micro E-mini Russell 2000 future', class: 'index_future', parent: 'RTY' },
  // Cross-asset / intermarket
  { symbol: 'DXY', name: 'U.S. Dollar Index', class: 'fx' },
  { symbol: 'US10Y', name: 'U.S. 10-year Treasury yield', class: 'rates' },
  { symbol: 'VIX', name: 'CBOE Volatility Index', class: 'volatility' },
  { symbol: 'WTI', name: 'WTI crude oil', class: 'commodity' },
  { symbol: 'GOLD', name: 'Gold', class: 'commodity' },
  { symbol: 'USDCAD', name: 'USD/CAD exchange rate', class: 'fx' },
  // Sector / thematic ETFs
  { symbol: 'XLK', name: 'Technology Select Sector SPDR ETF', class: 'sector_etf' },
  { symbol: 'SMH', name: 'VanEck Semiconductor ETF', class: 'sector_etf' },
  { symbol: 'XLE', name: 'Energy Select Sector SPDR ETF', class: 'sector_etf' },
  { symbol: 'QQQ', name: 'Invesco QQQ (Nasdaq-100 ETF)', class: 'sector_etf' },
  // Mega-cap NQ constituents
  { symbol: 'AAPL', name: 'Apple Inc.', class: 'mega_cap' },
  { symbol: 'MSFT', name: 'Microsoft Corp.', class: 'mega_cap' },
  { symbol: 'NVDA', name: 'NVIDIA Corp.', class: 'mega_cap' },
];

/**
 * Directed, hand-seeded edges. See header for field meanings. Keep the list
 * readable and grouped by theme; the graph module indexes it both ways.
 */
export const EDGES = [
  // --- Index-future interrelations (broad US equity beta; highly co-moving) ---
  { from: 'ES', to: 'NQ', direction: 'positive', strengthPrior: 0.9, relation: 'peer',
    rationale: 'Both track US large-cap equity risk; ES is the broad-beta anchor for NQ.' },
  { from: 'YM', to: 'NQ', direction: 'positive', strengthPrior: 0.8, relation: 'peer',
    rationale: 'Dow and Nasdaq-100 share macro/risk drivers; YM is value-tilted vs NQ growth.' },
  { from: 'RTY', to: 'NQ', direction: 'positive', strengthPrior: 0.65, relation: 'peer',
    rationale: 'Small caps share risk-on/off beta but diverge on rates & domestic growth.' },
  { from: 'ES', to: 'YM', direction: 'positive', strengthPrior: 0.85, relation: 'peer',
    rationale: 'Both broad US large-cap; strong co-movement.' },
  { from: 'ES', to: 'RTY', direction: 'positive', strengthPrior: 0.7, relation: 'peer',
    rationale: 'Shared equity-risk beta; RTY more rate/credit sensitive.' },

  // --- Intermarket links into NQ --------------------------------------------
  { from: 'US10Y', to: 'NQ', direction: 'inverse', strengthPrior: 0.7, relation: 'intermarket',
    rationale: 'Rising long-end yields compress growth/tech valuations → headwind for NQ.' },
  { from: 'DXY', to: 'NQ', direction: 'inverse', strengthPrior: 0.5, relation: 'intermarket',
    rationale: 'A stronger dollar tightens financial conditions and dents mega-cap overseas revenue.' },
  { from: 'VIX', to: 'NQ', direction: 'inverse', strengthPrior: 0.8, relation: 'intermarket',
    rationale: 'VIX rises as equities fall (risk-off); classic inverse to index futures.' },
  { from: 'VIX', to: 'ES', direction: 'inverse', strengthPrior: 0.85, relation: 'intermarket',
    rationale: 'VIX is derived from S&P options; strongest inverse with ES.' },
  { from: 'DXY', to: 'GOLD', direction: 'inverse', strengthPrior: 0.6, relation: 'intermarket',
    rationale: 'Gold is priced in USD; a stronger dollar typically pressures gold.' },
  { from: 'WTI', to: 'XLE', direction: 'positive', strengthPrior: 0.8, relation: 'sector',
    rationale: 'Energy-sector equities track crude oil prices.' },
  { from: 'WTI', to: 'USDCAD', direction: 'inverse', strengthPrior: 0.6, relation: 'intermarket',
    rationale: 'CAD is a petro-currency; higher oil → stronger CAD → lower USD/CAD.' },
  { from: 'GOLD', to: 'XLE', direction: 'positive', strengthPrior: 0.2, relation: 'sector',
    rationale: 'Loose commodity/inflation linkage; weak prior.' },

  // --- Sector-ETF relationships to NQ ---------------------------------------
  { from: 'XLK', to: 'NQ', direction: 'positive', strengthPrior: 0.85, relation: 'sector',
    rationale: 'Technology is the dominant NQ sector; XLK and NQ move together.' },
  { from: 'SMH', to: 'NQ', direction: 'positive', strengthPrior: 0.8, relation: 'sector',
    rationale: 'Semiconductors lead tech risk appetite; SMH strength usually lifts NQ.' },
  { from: 'SMH', to: 'XLK', direction: 'positive', strengthPrior: 0.8, relation: 'sector',
    rationale: 'Semis are a large, leading slice of the tech sector.' },
  { from: 'QQQ', to: 'NQ', direction: 'positive', strengthPrior: 0.97, relation: 'peer',
    rationale: 'QQQ is the Nasdaq-100 ETF — effectively the same underlying as NQ.' },

  // --- Lead-lag: semis often lead the tape ----------------------------------
  { from: 'SMH', to: 'NQ', direction: 'lead-lag', strengthPrior: 0.5, relation: 'sector',
    rationale: 'Semis frequently turn before the broader Nasdaq (sentiment bellwether).' },

  // --- Mega-cap → index influence (NQ is cap-weighted) ----------------------
  { from: 'AAPL', to: 'NQ', direction: 'positive', strengthPrior: 0.7, relation: 'constituent',
    rationale: 'Apple is a top NQ weight; its moves push the index directly.' },
  { from: 'MSFT', to: 'NQ', direction: 'positive', strengthPrior: 0.7, relation: 'constituent',
    rationale: 'Microsoft is a top NQ weight; large direct index contribution.' },
  { from: 'NVDA', to: 'NQ', direction: 'positive', strengthPrior: 0.75, relation: 'constituent',
    rationale: 'NVIDIA is a top NQ weight and the key AI/semis bellwether.' },
  { from: 'NVDA', to: 'SMH', direction: 'positive', strengthPrior: 0.85, relation: 'constituent',
    rationale: 'NVIDIA is a dominant SMH holding; drives the semiconductor ETF.' },
  { from: 'AAPL', to: 'XLK', direction: 'positive', strengthPrior: 0.6, relation: 'constituent',
    rationale: 'Apple is a top XLK holding.' },
  { from: 'MSFT', to: 'XLK', direction: 'positive', strengthPrior: 0.6, relation: 'constituent',
    rationale: 'Microsoft is a top XLK holding.' },
];
