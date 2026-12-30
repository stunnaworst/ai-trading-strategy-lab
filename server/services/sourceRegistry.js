// =============================================================================
//  sourceRegistry.js — FOUNDATION ("seed") layer for cross-input interaction
//  learning: a CATALOG of the data sources the FUTURE market-news-ingestion
//  engine will poll, with structured metadata + honesty labels.
//
//  WHAT THIS IS:
//   - A static, hand-curated registry of news / macro / geopolitics sources,
//     aligned with the uploaded `market-news-ingestion` SKILL.md (source names,
//     credibility tiers, poll cadence hints). It is DOMAIN KNOWLEDGE / PRIORS.
//
//  WHAT THIS IS *NOT*:
//   - It is NOT the ingestion engine. Nothing here fetches, polls or parses a
//     feed. The adapters that actually pull each source are a FUTURE milestone;
//     every keyed source (and every source without a built adapter yet) is
//     marked "adapter pending".
//
//  HONESTY LABELS (honestyLabel field) — mandatory everywhere user-facing:
//     REAL         — a live adapter already exists in THIS codebase and pulls
//                    real data (today: only Forex Factory).
//     ADAPTER_PENDING — a real, free/keyed source we intend to pull, but the
//                    adapter is NOT built yet. No data flows from it today.
//     ILLUSTRATIVE — a clearly-labelled placeholder standing in for a class of
//                    source where no keyless feed exists (e.g. wire geopolitics).
//                    Never mistaken for a real feed.
//
//  credibilityTier mirrors the SKILL.md taxonomy:
//     official | wire | established | low | company
//
//  Each entry shape:
//    {
//      id, name, category, url, auth ('keyless'|'keyed'), credibilityTier,
//      cadenceHint, coverage, honestyLabel, notes
//    }
//
//  This is a DATA tool, not financial advice.
// =============================================================================

/** Honesty-label constants (single source of truth for the strings). */
export const HONESTY = Object.freeze({
  REAL: 'REAL',
  ADAPTER_PENDING: 'ADAPTER_PENDING',
  ILLUSTRATIVE: 'ILLUSTRATIVE',
  REMOVED: 'REMOVED', // source intentionally removed (e.g. Yahoo, per user directive)
});

/** Credibility tiers (from market-news-ingestion SKILL.md). */
export const CREDIBILITY_TIERS = Object.freeze([
  'official',    // central banks, BLS/BEA, SEC, FRED, Federal Register, OFAC/BIS
  'wire',        // Reuters/AP/Bloomberg/Dow Jones (via aggregators)
  'established',  // major financial outlets
  'low',         // promotional / SEO ("stocks to buy")
  'company',     // company press releases (primary but self-interested)
]);

// ---------------------------------------------------------------------------
//  1) MARKET NEWS FEEDS
// ---------------------------------------------------------------------------
const MARKET_NEWS = [
  {
    id: 'forex_factory_calendar',
    name: 'Forex Factory — weekly economic calendar (red folder)',
    category: 'market_news',
    url: 'https://nfs.faireconomy.media/ff_calendar_thisweek.json',
    auth: 'keyless',
    credibilityTier: 'established', // third-party aggregator of official events
    cadenceHint: 'Once per session + before each trading window',
    coverage: 'High-impact ("red folder") macro events by currency (USD/CAD used)',
    honestyLabel: HONESTY.REAL, // the ONLY live adapter today (forexFactoryCalendar.js)
    notes:
      'Already REAL in this codebase (services/forexFactoryCalendar.js, 45-min cache, '
      + 'fail-safe null). Feeds the news guard. Aggregator, not an exchange feed.',
  },
  {
    id: 'cnbc_futures_bars',
    name: 'CNBC public futures charts (NQ, ES)',
    category: 'market_news',
    url: 'https://www.cnbc.com/quotes/@ND.1',
    auth: 'keyless',
    credibilityTier: 'established',
    cadenceHint: 'Once a minute while futures are open',
    coverage: '1-minute front-month NQ and ES bars; also used for MNQ and MES',
    honestyLabel: HONESTY.REAL,
    notes: 'The price source for the demo. Unofficial: it can stop, and then entries stop. See services/freeFeed.js.',
  },
  {
    id: 'tradingview_feed',
    name: 'TradingView alert webhook (optional, paid plan)',
    category: 'market_news',
    url: 'https://www.tradingview.com/',
    auth: 'keyed',
    credibilityTier: 'established',
    cadenceHint: 'One message a minute while the owner\'s alert is running',
    coverage: '1-minute bars, point values and tick sizes',
    honestyLabel: HONESTY.REAL,
    notes: 'Not needed. Its terms do not allow automated decisions, so the agent does not approve trades on it.',
  },
  {
    id: 'yahoo_finance_news',
    name: 'Yahoo Finance — REMOVED',
    category: 'market_news',
    url: null,
    auth: 'keyless',
    credibilityTier: 'established',
    cadenceHint: 'Not used — source removed',
    coverage: 'Formerly equity/ETF price (dataService) + news RSS + cross-asset quotes (macro)',
    honestyLabel: HONESTY.REMOVED,
    notes:
      'REMOVED per explicit user directive ("stop using yahoo completely"). All Yahoo '
      + 'price, quote and news fetches were deleted. Index futures prices now '
      + 'come from the free futures feed; macro cross-asset and mega-cap prices are UNAVAILABLE.',
  },
  {
    id: 'gdelt_doc',
    name: 'GDELT DOC 2.0 API',
    category: 'market_news',
    url: 'https://api.gdeltproject.org/api/v2/doc/doc',
    auth: 'keyless',
    credibilityTier: 'established',
    cadenceHint: 'Every 15 min (index refreshes every 15 min); ~1 req / 5 s',
    coverage: 'Global/geopolitical news, 65 languages, tone + volume timelines',
    honestyLabel: HONESTY.ADAPTER_PENDING,
    notes: 'Keyless. Primary geopolitics/tone source for the future engine.',
  },
  {
    id: 'finnhub_news',
    name: 'Finnhub — /news (general) & /company-news',
    category: 'market_news',
    url: 'https://finnhub.io/api/v1',
    auth: 'keyed',
    credibilityTier: 'established',
    cadenceHint: 'General every 1 min; company-news (top-10 NQ weights) every 5 min',
    coverage: 'Market + company news (REST)',
    honestyLabel: HONESTY.ADAPTER_PENDING,
    notes: 'Requires FINNHUB_API_KEY. Free limit 60 calls/min. Adapter pending / key required.',
  },
  {
    id: 'marketaux_news',
    name: 'Marketaux — /v1/news/all',
    category: 'market_news',
    url: 'https://api.marketaux.com/v1/news/all',
    auth: 'keyed',
    credibilityTier: 'established',
    cadenceHint: 'Every 15 min 06:00–20:00 ET weekdays; hourly otherwise (≤90/day)',
    coverage: 'News with ticker tags + provider sentiment (-1..1)',
    honestyLabel: HONESTY.ADAPTER_PENDING,
    notes: 'Requires MARKETAUX_API_KEY. Free 100 req/day, 3 articles/req. Adapter pending / key required.',
  },
  {
    id: 'alpha_vantage_news_sentiment',
    name: 'Alpha Vantage — NEWS_SENTIMENT',
    category: 'market_news',
    url: 'https://www.alphavantage.co/query?function=NEWS_SENTIMENT',
    auth: 'keyed',
    credibilityTier: 'established',
    cadenceHint: 'Hourly 07:00–17:00 ET weekdays (cross-check only)',
    coverage: 'Sentiment-scored news with topic filters',
    honestyLabel: HONESTY.ADAPTER_PENDING,
    notes: 'Requires ALPHAVANTAGE_API_KEY. Free 25 req/day. Adapter pending / key required.',
  },
];

// ---------------------------------------------------------------------------
//  2) MACRO / CENTRAL-BANK SOURCES
// ---------------------------------------------------------------------------
const MACRO = [
  {
    id: 'fed_rss',
    name: 'U.S. Federal Reserve — press & speeches RSS',
    category: 'macro',
    url: 'https://www.federalreserve.gov/feeds/press_all.xml',
    auth: 'keyless',
    credibilityTier: 'official',
    cadenceHint: 'Every 5 min; every 30 s in the 10 min around a scheduled decision',
    coverage: 'FOMC decisions, statements, speeches',
    honestyLabel: HONESTY.ADAPTER_PENDING,
    notes: 'Keyless RSS. Primary rate-policy source.',
  },
  {
    id: 'ecb_rss',
    name: 'European Central Bank — press RSS',
    category: 'macro',
    url: 'https://www.ecb.europa.eu/rss/press.html',
    auth: 'keyless',
    credibilityTier: 'official',
    cadenceHint: 'Every 5 min; every 30 s around a scheduled decision',
    coverage: 'ECB rate decisions, statements, speeches',
    honestyLabel: HONESTY.ADAPTER_PENDING,
    notes: 'Keyless RSS.',
  },
  {
    id: 'boe_rss',
    name: 'Bank of England — news RSS',
    category: 'macro',
    url: 'https://www.bankofengland.co.uk/rss/news',
    auth: 'keyless',
    credibilityTier: 'official',
    cadenceHint: 'Every 5 min; every 30 s around a scheduled decision',
    coverage: 'BoE rate decisions, statements, speeches',
    honestyLabel: HONESTY.ADAPTER_PENDING,
    notes: 'Keyless RSS.',
  },
  {
    id: 'boj_rss',
    name: 'Bank of Japan — releases RSS',
    category: 'macro',
    url: 'https://www.boj.or.jp/en/rss/whatsnew.xml',
    auth: 'keyless',
    credibilityTier: 'official',
    cadenceHint: 'Every 5 min; every 30 s around a scheduled decision',
    coverage: 'BoJ policy decisions, statements (relevant to JPY / Asian session)',
    honestyLabel: HONESTY.ADAPTER_PENDING,
    notes: 'Keyless RSS. Asian session not yet evaluated in this app (Phase 1).',
  },
  {
    id: 'bls_releases',
    name: 'U.S. Bureau of Labor Statistics (BLS) — releases',
    category: 'macro',
    url: 'https://www.bls.gov/feed/bls_latest.rss',
    auth: 'keyless',
    credibilityTier: 'official',
    cadenceHint: 'Every 5 min; every 15 s from 1 min before to 5 min after a release',
    coverage: 'CPI, jobs (NFP), PPI',
    honestyLabel: HONESTY.ADAPTER_PENDING,
    notes: 'Keyless. High-impact releases drive the NY-morning news-guard window.',
  },
  {
    id: 'bea_releases',
    name: 'U.S. Bureau of Economic Analysis (BEA) — releases',
    category: 'macro',
    url: 'https://www.bea.gov/news/rss.xml',
    auth: 'keyless',
    credibilityTier: 'official',
    cadenceHint: 'Every 5 min; tighten around scheduled releases',
    coverage: 'GDP, PCE (the Fed\'s preferred inflation gauge)',
    honestyLabel: HONESTY.ADAPTER_PENDING,
    notes: 'Keyless.',
  },
  {
    id: 'fred_api',
    name: 'FRED — Federal Reserve Economic Data API',
    category: 'macro',
    url: 'https://api.stlouisfed.org/fred',
    auth: 'keyed',
    credibilityTier: 'official',
    cadenceHint: 'After each scheduled release; daily refresh of 10-yr yield + DXY proxy',
    coverage: 'Official economic series after release (confirmation values)',
    honestyLabel: HONESTY.ADAPTER_PENDING,
    notes: 'Requires FRED_API_KEY (generous limits). Adapter pending / key required.',
  },
  {
    id: 'sec_edgar',
    name: 'SEC EDGAR — latest filings feed',
    category: 'macro',
    url: 'https://data.sec.gov',
    auth: 'keyless',
    credibilityTier: 'official',
    cadenceHint: 'Every 2 min, filtered to Nasdaq-100 heavyweights + key suppliers',
    coverage: '8-K, 10-Q, earnings filings',
    honestyLabel: HONESTY.ADAPTER_PENDING,
    notes:
      'Keyless BUT SEC REQUIRES a descriptive User-Agent header containing a contact '
      + 'email (e.g. "AI Trading Lab admin@example.com") on every request, and limits '
      + 'to 10 req/s. The future adapter MUST send this header or SEC will 403.',
  },
  {
    id: 'federal_register',
    name: 'Federal Register API',
    category: 'macro',
    url: 'https://www.federalregister.gov/api/v1',
    auth: 'keyless',
    credibilityTier: 'official',
    cadenceHint: 'Every 15 min weekdays; hourly weekends',
    coverage: 'Rules, notices — tariffs, regulatory actions',
    honestyLabel: HONESTY.ADAPTER_PENDING,
    notes: 'Keyless. Shared with the geopolitics/regulation channel below.',
  },
];

// ---------------------------------------------------------------------------
//  3) GEOPOLITICS
//  Keyless event/tone + sanctions/regulation sources are REAL-intent (adapter
//  pending). Wire geopolitics (Reuters/AP/Bloomberg squawk) has NO free keyless
//  feed, so it is represented by a clearly-labelled ILLUSTRATIVE placeholder —
//  never confused for a live feed.
// ---------------------------------------------------------------------------
const GEOPOLITICS = [
  {
    id: 'gdelt_events_tone',
    name: 'GDELT — events & tone (geopolitics channel)',
    category: 'geopolitics',
    url: 'https://api.gdeltproject.org/api/v2/doc/doc',
    auth: 'keyless',
    credibilityTier: 'established',
    cadenceHint: 'Every 15 min',
    coverage: 'Global conflict/geopolitical event volume + tone timelines',
    honestyLabel: HONESTY.ADAPTER_PENDING,
    notes: 'Keyless. Same source as market-news GDELT, read for the geopolitics channel.',
  },
  {
    id: 'ofac_recent_actions',
    name: 'U.S. Treasury OFAC — recent actions (sanctions)',
    category: 'geopolitics',
    url: 'https://ofac.treasury.gov/recent-actions',
    auth: 'keyless',
    credibilityTier: 'official',
    cadenceHint: 'Every 15 min weekdays; hourly weekends',
    coverage: 'Sanctions designations / removals',
    honestyLabel: HONESTY.ADAPTER_PENDING,
    notes: 'Keyless. Sanctions can move energy/defense/chip names.',
  },
  {
    id: 'bis_commerce',
    name: 'U.S. Commerce BIS — export controls / entity list',
    category: 'geopolitics',
    url: 'https://www.bis.gov',
    auth: 'keyless',
    credibilityTier: 'official',
    cadenceHint: 'Every 15 min weekdays; hourly weekends',
    coverage: 'Chip export controls, entity-list actions (directly hits SMH/NVDA/AMD)',
    honestyLabel: HONESTY.ADAPTER_PENDING,
    notes: 'Keyless. High NQ relevance via semiconductors.',
  },
  {
    id: 'federal_register_geo',
    name: 'Federal Register — tariffs / trade actions (geopolitics view)',
    category: 'geopolitics',
    url: 'https://www.federalregister.gov/api/v1',
    auth: 'keyless',
    credibilityTier: 'official',
    cadenceHint: 'Every 15 min weekdays; hourly weekends',
    coverage: 'Tariff and trade-policy notices',
    honestyLabel: HONESTY.ADAPTER_PENDING,
    notes: 'Keyless. Same endpoint as the macro Federal Register entry, geopolitics lens.',
  },
  {
    id: 'cb_geopolitics_rss',
    name: 'Central-bank RSS (geopolitics/policy lens)',
    category: 'geopolitics',
    url: 'https://www.federalreserve.gov/feeds/press_all.xml',
    auth: 'keyless',
    credibilityTier: 'official',
    cadenceHint: 'Every 5 min; tighten around decisions',
    coverage: 'Policy statements with geopolitical implications (reuses Fed/ECB/BoE/BoJ RSS)',
    honestyLabel: HONESTY.ADAPTER_PENDING,
    notes: 'Reuses the macro central-bank feeds; listed here so the geopolitics channel has policy context.',
  },
  {
    id: 'wire_geopolitics_illustrative',
    name: 'Wire geopolitics (Reuters/AP/Bloomberg squawk) — ILLUSTRATIVE placeholder',
    category: 'geopolitics',
    url: null,
    auth: 'keyed', // real wires are paywalled/licensed; no free keyless feed exists
    credibilityTier: 'wire',
    cadenceHint: 'N/A — no free keyless feed; placeholder only',
    coverage: 'Breaking wire geopolitics (conflict escalation, OPEC, elections) — DEMO stand-in',
    honestyLabel: HONESTY.ILLUSTRATIVE,
    notes:
      'ILLUSTRATIVE / DEMO ONLY. There is NO free keyless wire feed; real-time wire '
      + 'squawk is paywalled/licensed. This entry represents the CLASS of source so the '
      + 'graph/monitor can reserve a "wire geopolitics" channel. It produces NO data. '
      + 'SKILL.md notes free tiers miss real-time squawk and paywalled wire stories.',
  },
];

/** The full registry (ordered: market news → macro → geopolitics). */
export const SOURCES = Object.freeze([...MARKET_NEWS, ...MACRO, ...GEOPOLITICS]);

// ---------------------------------------------------------------------------
//  Query helpers (read-only, pure).
// ---------------------------------------------------------------------------

/** All sources in a category ('market_news' | 'macro' | 'geopolitics'). */
export function sourcesByCategory(category) {
  return SOURCES.filter((s) => s.category === category);
}

/** Look up a single source by id (or undefined). */
export function getSource(id) {
  return SOURCES.find((s) => s.id === id);
}

/** Sources matching an honesty label (REAL / ADAPTER_PENDING / ILLUSTRATIVE). */
export function sourcesByHonesty(label) {
  return SOURCES.filter((s) => s.honestyLabel === label);
}

/**
 * Compact catalog summary for the API / knowledge view. Counts by category,
 * honesty label and auth so the UI can state "1 REAL, N adapter-pending" etc.
 */
export function registrySummary() {
  const by = (key) =>
    SOURCES.reduce((acc, s) => { acc[s[key]] = (acc[s[key]] || 0) + 1; return acc; }, {});
  return {
    total: SOURCES.length,
    byCategory: by('category'),
    byHonesty: by('honestyLabel'),
    byAuth: by('auth'),
    note:
      'A catalog of sources. Each entry carries its own status label. '
      + 'This is a data map, not financial advice.',
  };
}
