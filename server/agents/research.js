// =============================================================================
//  Agent 2 — Research Paper Analysis
//  Consumes a prior extraction result (from an uploaded PDF or an arXiv/SSRN
//  link, produced by services/research.js) OR falls back to a built-in sample
//  research note so the pipeline always has something to show. Honest when no
//  real paper was provided.
// =============================================================================
export const meta = { id: 'research', name: 'Research Paper Analysis', emoji: '🔬' };

// A built-in, clearly-labelled sample so the research map is never empty in demo.
const SAMPLE = {
  title: 'Sample note: Time-Series Momentum (illustrative)',
  hypothesis:
    'Assets that have risen over the past N periods tend to continue rising over the near term (momentum persists).',
  rules: [
    'Go long when the trailing return over the lookback window is positive.',
    'Exit / stay flat when trailing return turns negative.',
  ],
  claimedResults: [
    'Academic studies report positive, significant momentum premia across many asset classes (illustrative summary).',
  ],
  source: 'builtin-sample',
  extracted: true,
};

export function run(ctx) {
  // ctx.research may be set by the /research endpoint before a run.
  const r = ctx.research && ctx.research.extracted ? ctx.research : SAMPLE;
  ctx.research = r;

  const honest =
    r.source === 'builtin-sample'
      ? 'No paper was uploaded, so a built-in illustrative momentum note is shown. Upload a PDF or paste an arXiv/SSRN link to analyze a real paper.'
      : r.source === 'pdf'
        ? `Parsed an uploaded PDF (${r.pages || '?'} pages, ${r.charsAnalyzed || '?'} chars).`
        : `Parsed an abstract from a link (${r.origin || 'external'}).`;

  const reasoning =
    `${honest} Heuristically extracted: HYPOTHESIS — "${truncate(r.hypothesis, 140)}"; ` +
    `${(r.rules || []).length} candidate rule(s); ${(r.claimedResults || []).length} claimed result(s). ` +
    `Extraction is keyword/section-based (not an LLM) and may be imperfect.`;

  return {
    ...meta,
    status: 'done',
    inputs: { source: r.source },
    outputs: {
      title: r.title,
      hypothesis: r.hypothesis,
      rules: r.rules,
      claimedResults: r.claimedResults,
      source: r.source,
    },
    reasoning,
  };
}

function truncate(s, n) { s = String(s || ''); return s.length > n ? s.slice(0, n) + '…' : s; }
