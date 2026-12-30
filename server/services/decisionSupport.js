// =============================================================================
//  decisionSupport.js — the Step-6 structured decision-support output shape
//  (market-data-news-guard skill, Step 6).
//
//  Combines the data the lab ALREADY has (news-guard result, macro cross-asset +
//  mega-caps, DEMO breadth internals, session clock) into a single honest object
//  that: summarizes each source separately, keeps FACTS apart from OPINION,
//  flags disagreements, carries citations, gives a confidence score, states a
//  net NQ view, and ends with an explicit `tradeAllowed: 'YES'|'NO'` field plus a
//  "not enough reliable information" state.
//
//  HONESTY: prices come from one source, the futures price feed (NQ, MNQ,
//  ES, MES). Cross-asset and mega-cap readings have no feed and are reported as
//  unavailable. One source cannot be cross-checked, so confidence stays low.
// =============================================================================
import { newsGuardStatusLine } from './newsGuard.js';

const DISCLAIMER =
  'Decision support only, not financial advice. Index prices come from one source '
  + '(the futures price feed). Cross-asset and mega-cap readings are unavailable.';

/**
 * Build the Step-6 structured decision-support object.
 * @param {object} args
 * @param {object} args.newsGuard  result of evaluateNewsGuard()
 * @param {object} [args.macro]    getMacroContext() snapshot (or watch macro)
 * @param {object} [args.internals] computeInternals() snapshot (DEMO breadth)
 * @param {object} [args.session]  getSession() snapshot
 */
export function buildDecisionSupport({ newsGuard, macro = {}, internals = {}, session = {} } = {}) {
  // --- Sources used, each labelled with its real provenance + credibility ----
  const sources = [
    {
      name: 'Futures price feed (NQ, MNQ, ES, MES)',
      role: 'Index futures prices',
      credibility: (internals.dataSource && internals.dataSource !== 'none') ? 'REAL' : 'NOT CONNECTED',
      note: (internals.dataSource && internals.dataSource !== 'none') ? internals.breadthLabel : 'No current prices.',
    },
    {
      name: newsGuard?.calendarIsReal ? 'Forex Factory calendar' : 'Built-in recurring calendar',
      role: 'Red-folder no-trade windows (news guard)',
      credibility: newsGuard?.calendarIsReal ? 'REAL' : 'ILLUSTRATIVE/APPROXIMATE',
      note: newsGuard?.calendarIsReal ? 'This week\'s published events.' : 'Approximate recurring windows only.',
    },
  ];

  // --- FACTS (real numbers where we actually have them) ----------------------
  const facts = [];
  if ((internals.dataSource && internals.dataSource !== 'none')) facts.push(`${internals.breadthLabel} [price feed]`);
  for (const c of macro.crossAsset || []) {
    if (c.source === 'REAL' && c.changePct != null) {
      facts.push(`${c.label}: ${c.changePct >= 0 ? '+' : ''}${c.changePct}% [REAL]`);
    }
  }
  for (const m of macro.megaCaps || []) {
    if (m.source === 'REAL' && m.changePct != null) {
      facts.push(`${m.symbol}: ${m.changePct >= 0 ? '+' : ''}${m.changePct}%${m.likelyMovesNq ? ' (flagged NQ-mover)' : ''} [REAL]`);
    }
  }
  if (!facts.length) {
    facts.push('No real market data available right now. [none]');
  }

  // --- OPINIONS / ILLUSTRATIVE (headlines, curated narratives) ---------------
  const opinions = (macro.headlines || []).map((h) =>
    `${h.symbol}: "${h.title}" [${h.publisher || 'n/a'}, ${h.source === 'REAL' ? 'REAL headline (opinion/commentary)' : 'ILLUSTRATIVE curated'}]`);
  if (!opinions.length) opinions.push('No headlines retrieved. [none]');

  // --- DISAGREEMENTS (honest cross-checks within the data we have) -----------
  const disagreements = [];
  const breadthBias = internals.bias;            // bullish / bearish / neutral
  const riskTilt = macro.riskTilt;               // risk-on / risk-off / neutral
  if (breadthBias === 'bullish' && riskTilt === 'risk-off') {
    disagreements.push('NQ and ES are both up while macro risk tilt is risk-off — mixed signal; lower confidence.');
  }
  if (breadthBias === 'bearish' && riskTilt === 'risk-on') {
    disagreements.push('NQ and ES are both down while macro risk tilt is risk-on — mixed signal; lower confidence.');
  }
  if (!disagreements.length) {
    disagreements.push('No disagreement found, but there is only one price source, so that means little.');
  }

  // --- NET NQ VIEW (direction + 2–3 drivers) ---------------------------------
  let direction = 'neutral';
  if (riskTilt === 'risk-on' || breadthBias === 'bullish') direction = 'bullish';
  if (riskTilt === 'risk-off' || breadthBias === 'bearish') direction = 'bearish';
  if ((riskTilt === 'risk-on' && breadthBias === 'bearish')
    || (riskTilt === 'risk-off' && breadthBias === 'bullish')) direction = 'unclear (sources conflict)';

  const drivers = [];
  for (const m of (macro.megaCaps || []).filter((x) => x.likelyMovesNq).slice(0, 2)) {
    drivers.push(`${m.symbol} ${m.changePct >= 0 ? '+' : ''}${m.changePct}% (heavyweight, ${m.source})`);
  }
  const y10 = (macro.crossAsset || []).find((c) => c.label && c.label.includes('10Y'));
  if (y10 && y10.changePct != null) {
    drivers.push(`10Y yield ${y10.changePct >= 0 ? '+' : ''}${y10.changePct}% (rates channel, ${y10.source})`);
  }
  if (macro.calendar?.nextHighImpact) {
    drivers.push(`Next window: ${macro.calendar.nextHighImpact.label} in ~${macro.calendar.nextHighImpact.minutesAway} min`);
  }
  if (!drivers.length) drivers.push('No dominant NQ driver identified from available data.');

  // --- CONFIDENCE (kept low; lowered further when data is thin/conflicting) --
  const anyRealData = !!macro.anyRealData || (internals.dataSource && internals.dataSource !== 'none');
  let confidence = anyRealData ? 0.4 : 0.15;      // single-source ceiling is modest
  if (disagreements.length && !disagreements[0].startsWith('No disagreement')) confidence -= 0.1;
  confidence = Math.max(0.05, Math.min(0.5, +confidence.toFixed(2)));

  // --- NOT ENOUGH RELIABLE INFORMATION ---------------------------------------
  // Honest trigger: if we have no REAL market data at all, we don't guess.
  const notEnoughInfo = !anyRealData;

  // --- EXPLICIT TRADE-ALLOWED GATE ------------------------------------------
  // News guard is the HARD gate; and we never greenlight on "not enough info".
  const blockedByGuard = !!newsGuard?.blockNewEntries;
  const tradeAllowed = (blockedByGuard || notEnoughInfo) ? 'NO' : 'YES';

  const tradeAllowedReason = blockedByGuard
    ? `Blocked by the news guard: ${newsGuard.reason}`
    : notEnoughInfo
      ? 'Not enough reliable information: no current market prices.'
      : 'News guard clear and prices are current. One source only: low confidence, not a signal.';

  return {
    basis: 'STEP-6 DECISION SUPPORT',
    disclaimer: DISCLAIMER,
    generatedAt: new Date().toISOString(),
    session: { session: session.session, subPhase: session.subPhase, eastern: session.eastern },
    sources,
    facts,
    opinions,
    disagreements,
    citations: sources.map((x) => `${x.name}: ${x.credibility}`),
    newsGuard: {
      statusLine: newsGuardStatusLine(newsGuard),
      tradeAllowed: newsGuard?.tradeAllowed ?? 'NO',
      reason: newsGuard?.reason ?? 'news guard unavailable',
      window: newsGuard?.window ?? null,
      basis: newsGuard?.basis ?? null,
    },
    nqView: { direction, drivers, confidence },
    agreement: 'One price source, so nothing is cross-checked.',
    confidence,
    notEnoughInfo,
    tradeAllowed,          // explicit YES/NO, required by the skill
    tradeAllowedReason,
  };
}
