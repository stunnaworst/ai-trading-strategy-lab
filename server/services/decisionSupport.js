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
//  HONESTY: Phase 1 is effectively SINGLE-SOURCE (Yahoo Finance) with an
//  ILLUSTRATIVE econ calendar and a DEMO breadth proxy. The skill (Step 3/5)
//  wants 2–3 independent cross-checked feeds + multi-source agreement; that is
//  NOT available without keys, so every field here is labelled with its true
//  provenance and confidence is kept low. This is decision support, not
//  financial advice, and not a real multi-source news model.
// =============================================================================
import { newsGuardStatusLine } from './newsGuard.js';

const DISCLAIMER =
  'DECISION SUPPORT ONLY — not financial advice. Phase-1 DEMO. Single-source '
  + '(Yahoo Finance), ILLUSTRATIVE econ calendar, DEMO breadth proxy. No real '
  + 'multi-source cross-check or agreement (skill Steps 3–5 require keys not '
  + 'present in Phase 1).';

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
      name: 'Yahoo Finance',
      role: 'Prices / cross-asset / mega-cap moves',
      credibility: 'MEDIUM — single source',
      note: 'Skill Step 3 wants 2–3 independent price/news feeds; only Yahoo is '
        + 'available in Phase 1 (no keys). Yahoo may be one input, never the source of truth.',
    },
    {
      name: 'Built-in recurring econ calendar',
      role: 'Red-folder no-trade windows (news guard)',
      credibility: 'ILLUSTRATIVE/APPROXIMATE',
      note: 'Not a real Forex Factory feed; approximate recurring windows only.',
    },
    {
      name: 'DEMO breadth proxy ($ADD/$VOLD/$TICK)',
      role: 'Market internals',
      credibility: 'DEMO PROXY',
      note: internals.note || 'Synthetic/derived breadth proxy, clearly labelled DEMO.',
    },
  ];

  // --- FACTS (real numbers where we actually have them) ----------------------
  const facts = [];
  for (const c of macro.crossAsset || []) {
    if (c.source === 'REAL' && c.changePct != null) {
      facts.push(`${c.label}: ${c.changePct >= 0 ? '+' : ''}${c.changePct}% [Yahoo Finance, REAL]`);
    }
  }
  for (const m of macro.megaCaps || []) {
    if (m.source === 'REAL' && m.changePct != null) {
      facts.push(`${m.symbol}: ${m.changePct >= 0 ? '+' : ''}${m.changePct}%${m.likelyMovesNq ? ' (flagged NQ-mover)' : ''} [Yahoo Finance, REAL]`);
    }
  }
  if (!facts.length) {
    facts.push('No REAL market data available right now (live feed unreachable) — see Opinions/Illustrative. [none]');
  }

  // --- OPINIONS / ILLUSTRATIVE (headlines, curated narratives) ---------------
  const opinions = (macro.headlines || []).map((h) =>
    `${h.symbol}: "${h.title}" [${h.publisher || 'n/a'}, ${h.source === 'REAL' ? 'Yahoo headline (opinion/commentary)' : 'ILLUSTRATIVE curated'}]`);
  if (!opinions.length) opinions.push('No headlines retrieved. [none]');

  // --- DISAGREEMENTS (honest cross-checks within the data we have) -----------
  const disagreements = [];
  const breadthBias = internals.bias;            // bullish / bearish / neutral
  const riskTilt = macro.riskTilt;               // risk-on / risk-off / neutral
  if (breadthBias === 'bullish' && riskTilt === 'risk-off') {
    disagreements.push('DEMO breadth proxy is bullish while macro risk tilt is risk-off — mixed signal; lower confidence.');
  }
  if (breadthBias === 'bearish' && riskTilt === 'risk-on') {
    disagreements.push('DEMO breadth proxy is bearish while macro risk tilt is risk-on — mixed signal; lower confidence.');
  }
  if (!disagreements.length) {
    disagreements.push('No cross-source disagreement detected — but note this is single-source, so "agreement" is weak (skill Step 5 wants independent sources).');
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
    drivers.push(`Next window: ${macro.calendar.nextHighImpact.label} in ~${macro.calendar.nextHighImpact.minutesAway} min (ILLUSTRATIVE)`);
  }
  if (!drivers.length) drivers.push('No dominant NQ driver identified from available data.');

  // --- CONFIDENCE (kept low; lowered further when data is thin/conflicting) --
  const anyRealData = !!macro.anyRealData;
  let confidence = anyRealData ? 0.4 : 0.15;      // single-source ceiling is modest
  if (disagreements.length && !disagreements[0].startsWith('No cross-source')) confidence -= 0.1;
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
      ? 'Not enough reliable information — no REAL market data available right now, so no trade is greenlit (skill Step 6).'
      : 'News guard clear and some REAL data available. NOTE: still single-source/DEMO — treat as low-confidence support, not a signal.';

  return {
    basis: 'STEP-6 DECISION SUPPORT',
    disclaimer: DISCLAIMER,
    generatedAt: new Date().toISOString(),
    session: { session: session.session, subPhase: session.subPhase, eastern: session.eastern },
    sources,
    facts,
    opinions,
    disagreements,
    citations: [
      'Prices/mega-caps/cross-asset: Yahoo Finance public chart API (single source, Phase 1).',
      'News windows: built-in recurring econ calendar (ILLUSTRATIVE/APPROXIMATE).',
      'Breadth: DEMO $ADD/$VOLD/$TICK proxy.',
    ],
    newsGuard: {
      statusLine: newsGuardStatusLine(newsGuard),
      tradeAllowed: newsGuard?.tradeAllowed ?? 'NO',
      reason: newsGuard?.reason ?? 'news guard unavailable',
      window: newsGuard?.window ?? null,
      basis: newsGuard?.basis ?? null,
    },
    nqView: { direction, drivers, confidence },
    agreement: 'single-source (Yahoo) — NOT multi-source agreement (Phase 1 has no independent feeds).',
    confidence,
    notEnoughInfo,
    tradeAllowed,          // explicit YES/NO, required by the skill
    tradeAllowedReason,
  };
}
