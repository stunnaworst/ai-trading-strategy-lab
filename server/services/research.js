// =============================================================================
//  research.js — Research-paper ingestion & heuristic extraction.
//
//  Supports:
//    - PDF uploads  -> text via pdf-parse
//    - arXiv / SSRN links -> fetch the abstract page, extract abstract text
//
//  Extraction is HEURISTIC (keyword/section based), not an LLM. It outputs a
//  structured { hypothesis, rules, claimedResults } and is honest when it
//  cannot find something. LLM-powered extraction is a Phase 2+ upgrade.
// =============================================================================
import { audit } from '../store/audit.js';

const TIMEOUT_MS = 12000;

async function fetchText(url) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; AITradingLab/1.0)' },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.text();
  } finally {
    clearTimeout(t);
  }
}

/** Pull readable text + title from an arXiv or SSRN abstract page. */
async function extractFromLink(link) {
  let abstractUrl = link.trim();
  // Normalize arXiv PDF/abs links to the abstract page.
  const arxivId = abstractUrl.match(/arxiv\.org\/(?:abs|pdf)\/([0-9]+\.[0-9]+)/i);
  if (arxivId) abstractUrl = `https://arxiv.org/abs/${arxivId[1]}`;

  const html = await fetchText(abstractUrl);

  // Title
  let title = (html.match(/<title>([^<]+)<\/title>/i)?.[1] || '').trim();
  title = decodeEntities(title.replace(/\s*\|\s*arXiv.*$/i, '').replace(/^\[[^\]]*\]\s*/, ''));

  // Abstract — arXiv uses <blockquote class="abstract">; fall back to meta desc.
  let abstract =
    html.match(/<blockquote class="abstract[^"]*">([\s\S]*?)<\/blockquote>/i)?.[1] ||
    html.match(/<meta name="description" content="([^"]+)"/i)?.[1] ||
    html.match(/<meta name="citation_abstract" content="([^"]+)"/i)?.[1] ||
    '';
  abstract = stripHtml(abstract).replace(/^abstract:?/i, '').trim();

  return { title, text: abstract, origin: abstractUrl };
}

function decodeEntities(s) {
  return String(s || '')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&nbsp;/g, ' ');
}

function stripHtml(s) {
  return decodeEntities(s.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
}

/** Heuristically derive {hypothesis, rules, claimedResults} from free text. */
export function heuristicExtract(text, title) {
  const clean = (text || '').replace(/\s+/g, ' ').trim();
  const sentences = clean.split(/(?<=[.!?])\s+/).filter((s) => s.length > 20);

  // Hypothesis: first sentence that states a claim/finding, else the first sentence.
  const hypSentence =
    sentences.find((s) => /\b(we (show|find|propose|argue)|hypothesi|predict|suggest that)\b/i.test(s)) ||
    sentences[0] ||
    'Could not confidently identify a hypothesis from the provided text.';

  // Trading rules: sentences mentioning signals/indicators/positions.
  const ruleKeywords = /\b(buy|sell|long|short|signal|threshold|momentum|reversal|moving average|rsi|breakout|strategy|rebalance|weight|factor|portfolio)\b/i;
  const rules = sentences.filter((s) => ruleKeywords.test(s)).slice(0, 5);

  // Claimed results: sentences with numbers/returns/sharpe/significance.
  const resultKeywords = /\b(\d+(\.\d+)?\s?%|sharpe|return|outperform|alpha|significant|annualized|drawdown|t-stat|p\s?<)\b/i;
  const claimedResults = sentences.filter((s) => resultKeywords.test(s)).slice(0, 5);

  return {
    title: title || 'Untitled research',
    hypothesis: hypSentence,
    rules: rules.length ? rules : ['No explicit trading rules detected in the text (common for theory papers).'],
    claimedResults: claimedResults.length
      ? claimedResults
      : ['No quantitative results detected in the available text (e.g. only an abstract was parsed).'],
    extracted: Boolean(clean.length > 40),
    charsAnalyzed: clean.length,
  };
}

/** Ingest from an uploaded PDF buffer. */
export async function ingestPdf(buffer, filename) {
  try {
    // pdf-parse is CommonJS; import dynamically so ESM stays clean.
    const { default: pdfParse } = await import('pdf-parse');
    const data = await pdfParse(buffer);
    const text = (data.text || '').trim();
    if (!text) throw new Error('No extractable text (scanned/image PDF?).');
    const result = heuristicExtract(text, filename);
    result.source = 'pdf';
    result.pages = data.numpages;
    audit('research', `Extracted research from PDF "${filename}"`, { pages: data.numpages, chars: text.length });
    return { ok: true, ...result };
  } catch (err) {
    audit('research', `PDF extraction failed for "${filename}"`, { error: err.message });
    return {
      ok: false,
      source: 'pdf',
      error: `Could not extract text from PDF: ${err.message}`,
      title: filename,
    };
  }
}

/** Ingest from an arXiv/SSRN (or generic) link. */
export async function ingestLink(link) {
  try {
    const { title, text, origin } = await extractFromLink(link);
    if (!text) throw new Error('Could not locate an abstract on that page.');
    const result = heuristicExtract(text, title);
    result.source = 'link';
    result.origin = origin;
    audit('research', `Extracted research from link`, { origin, chars: text.length });
    return { ok: true, ...result };
  } catch (err) {
    audit('research', `Link extraction failed`, { link, error: err.message });
    return {
      ok: false,
      source: 'link',
      error: `Could not fetch/parse that link: ${err.message}`,
      title: link,
    };
  }
}
