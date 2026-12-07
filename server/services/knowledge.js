// =============================================================================
//  knowledge.js — Loads + indexes the day-trading Knowledge Base (KB) so the
//  agents can CITE the exact file + line they leaned on in "How the AI decided".
//
//  Design (deliberately simple, no vector DB):
//   - At startup it reads every .md file in server/knowledge/ and the Q&A CSV.
//   - It keeps each file as an array of {line, text} and builds a tiny in-memory
//     keyword index (word -> list of {file, line, text}).
//   - Helpers:
//       snippetsFor(topic)  -> best KB lines for a named topic (confluence,
//                              gamma, internals, expected move, session, …)
//       search(query, n)    -> keyword search across the whole KB
//       cite(topic)         -> a compact citation {file, line, text} for a topic
//   - Topics map to curated keyword sets so citations are stable + relevant.
//
//  Everything is synchronous + readable on purpose (single-dev friendly).
// =============================================================================
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const KB_DIR = path.join(__dirname, '..', 'knowledge');

// ---------------------------------------------------------------------------
//  Load KB files into memory once.
// ---------------------------------------------------------------------------
/** @type {{file:string, lines:{line:number,text:string}[]}[]} */
const docs = [];
/** word -> [{file,line,text}] */
const index = new Map();
/** [{question, answer}] */
let qaPairs = [];

const STOP = new Set(
  ('the a an and or of to in is are for on at by with as be it its this that from into '
    + 'how what when which who why does do you your are not can will if then than').split(' '),
);

function tokenize(text) {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9$% .-]/g, ' ')
    .split(/\s+/)
    .map((w) => w.replace(/^[.-]+|[.-]+$/g, ''))
    .filter((w) => w && w.length > 1 && !STOP.has(w));
}

function addToIndex(file, line, text) {
  for (const w of new Set(tokenize(text))) {
    if (!index.has(w)) index.set(w, []);
    index.get(w).push({ file, line, text });
  }
}

function loadKB() {
  if (docs.length) return; // already loaded
  let files = [];
  try {
    files = fs.readdirSync(KB_DIR).filter((f) => f.endsWith('.md')).sort();
  } catch {
    files = [];
  }
  for (const file of files) {
    const raw = fs.readFileSync(path.join(KB_DIR, file), 'utf8');
    const lines = [];
    raw.split('\n').forEach((text, i) => {
      const trimmed = text.trim();
      if (!trimmed) return;
      const entry = { line: i + 1, text: trimmed };
      lines.push(entry);
      addToIndex(file, entry.line, entry.text);
    });
    docs.push({ file, lines });
  }
  // Q&A pairs (simple CSV: question,answer with quoted answers).
  try {
    qaPairs = parseQaCsv(fs.readFileSync(path.join(KB_DIR, 'qa_pairs.csv'), 'utf8'));
  } catch {
    qaPairs = [];
  }
}

/** Minimal CSV parser for the 2-column question,answer file (handles quotes). */
function parseQaCsv(raw) {
  const rows = [];
  let field = '';
  let row = [];
  let inQuotes = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (inQuotes) {
      if (ch === '"' && raw[i + 1] === '"') { field += '"'; i++; }
      else if (ch === '"') inQuotes = false;
      else field += ch;
    } else if (ch === '"') inQuotes = true;
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (field !== '' || row.length) { row.push(field); rows.push(row); row = []; field = ''; }
      if (ch === '\r' && raw[i + 1] === '\n') i++;
    } else field += ch;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows.slice(1) // drop header
    .filter((r) => r.length >= 2 && r[0])
    .map((r) => ({ question: r[0].trim(), answer: r[1].trim() }));
}

loadKB();

// ---------------------------------------------------------------------------
//  Topic → keyword map. Curated so citations stay relevant + stable.
// ---------------------------------------------------------------------------
const TOPICS = {
  confluence: ['confluence', 'checklist', 'score', 'sizing', 'points'],
  setups: ['orb', 'vwap', 'breakout', 'pullback', 'reversion', 'setup', 'gap'],
  gamma: ['gamma', 'dealer', 'call wall', 'put wall', 'positive', 'negative'],
  internals: ['internals', 'tick', 'add', 'vold', 'trin', 'breadth', 'advancing'],
  'expected move': ['expected', 'move', 'straddle', 'vix1d', 'rule of 16'],
  volatility: ['vix', 'volatility', 'vvix', 'term structure', 'contango', 'backwardation'],
  session: ['opening', 'midday', 'power hour', 'premarket', 'routine', 'session', 'close'],
  macro: ['cpi', 'ppi', 'nfp', 'fomc', 'fed', 'yields', 'dxy', 'calendar', 'news'],
  risk: ['risk', 'stop', 'drawdown', 'loss', 'position size', 'reward', 'r:r'],
  leadership: ['mega-cap', 'nvda', 'leadership', 'semiconductors', 'leaders'],
  structure: ['trend', 'structure', 'bos', 'choch', 'level', 'vwap', 'range'],
};

export function listTopics() {
  return Object.keys(TOPICS);
}

// ---------------------------------------------------------------------------
//  Keyword search across the whole KB. Returns best-scoring lines.
// ---------------------------------------------------------------------------
export function search(query, n = 3) {
  const terms = tokenize(query);
  const scores = new Map(); // key `${file}:${line}` -> {score, hit}
  for (const term of terms) {
    const hits = index.get(term) || [];
    for (const hit of hits) {
      const key = `${hit.file}:${hit.line}`;
      const cur = scores.get(key) || { score: 0, hit };
      cur.score += 1;
      scores.set(key, cur);
    }
  }
  return [...scores.values()]
    .sort((a, b) => b.score - a.score || a.hit.text.length - b.hit.text.length)
    .slice(0, n)
    .map((s) => ({ file: s.hit.file, line: s.hit.line, text: s.hit.text }));
}

/** Best KB snippets for a named topic (falls back to a free-text search). */
export function snippetsFor(topic, n = 2) {
  const keywords = TOPICS[topic] || [topic];
  return search(keywords.join(' '), n);
}

/** A single compact citation {file, line, text} for a topic, or null. */
export function cite(topic) {
  const [first] = snippetsFor(topic, 1);
  return first || null;
}

/** Format a citation as a short string: "07_setups…md:L31". */
export function citeLabel(topic) {
  const c = cite(topic);
  return c ? `${c.file}:L${c.line}` : null;
}

/** Return the loaded KB manifest (for an API/status endpoint). */
export function kbManifest() {
  return {
    files: docs.map((d) => ({ file: d.file, lines: d.lines.length })),
    qaPairs: qaPairs.length,
    topics: listTopics(),
    totalLines: docs.reduce((a, d) => a + d.lines.length, 0),
  };
}

/** Expose the Q&A pairs (used by an optional help endpoint). */
export function getQaPairs() {
  return qaPairs;
}
