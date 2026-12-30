// =============================================================================
//  main.js (frontend entry) — Wires the UI together: loads the universe, runs
//  the pipeline (with live SSE), and renders every dashboard panel from the
//  result. Pure vanilla ES modules, no build step.
// =============================================================================
import { api, $, el, toast } from './api.js';
import { renderPipelineSkeleton, streamPipeline } from './pipeline.js';
import { renderAgents, renderVotes, renderHowDecided } from './agents.js?v=1';
import { renderStrategies } from './strategies.js?v=1';
import { renderPriceChart, initEquityChart } from './charts.js?v=1';
import { renderResearchMap } from './researchMap.js?v=1';
import {
  refreshPositions, wireRiskButtons, wireGate, openGate, startTickLoop,
} from './trading.js?v=1';
import { refreshAudit, wireAudit } from './audit.js';
import { renderModes } from './modes.js?v=1';
import { startClock } from './clock.js';
import { startWatchPanel } from './watch.js?v=4';  // ?v bumped when watch.js changes (cache-bust)
import { startAgentEcosystemPanel } from './agentEcosystem.js?v=2';  // live agent coordination fabric
import { renderAccounts } from './accounts.js?v=5';  // ?v bumped when accounts.js changes (cache-bust)
import { renderDailyJournal, wireJournal } from './journal.js?v=1';  // daily trading journal panel

let currentResult = null;

// ---- Data source badge -----------------------------------------------------
function setDataBadge(source, note) {
  const badge = $('#data-badge');
  const map = {
    historical_csv: ['tag tag-real', 'REAL (your uploaded CSV)'],
    synthetic: ['tag tag-synthetic', 'SYNTHETIC (no price feed)'],
  };
  const [cls, label] = map[source] || ['badge badge-neutral', '—'];
  badge.className = cls;
  badge.textContent = label;
  badge.title = note || '';
}

// ---- Render a completed run ------------------------------------------------
function renderResult(result) {
  currentResult = result;
  document.body.classList.add('has-run'); // reveals the result panels (must precede chart sizing)
  setDataBadge(result.dataSource, result.dataNote);
  renderPriceChart(result);
  initEquityChart(result);
  renderStrategies(result.strategies, (sid) => openGate(sid));
  renderAgents(result.agents);
  renderVotes(result.votes, result.consensus);
  renderHowDecided(result);
  renderResearchMap(result.researchMap);
  refreshPositions();
  refreshAudit();
  toast(`Pipeline complete — ${result.strategies.length} strategies, consensus ${result.consensus.score}%.`, 'good');
}

// ---- Run the pipeline ------------------------------------------------------
async function runPipeline() {
  const symbol = $('#symbol').value;
  const timeframe = $('#timeframe').value;
  const btn = $('#run-btn');
  btn.disabled = true;
  btn.textContent = 'Running';
  renderPipelineSkeleton();
  try {
    const { runId } = await api.runPipeline(symbol, timeframe);
    streamPipeline(runId, (result) => {
      renderResult(result);
      btn.disabled = false;
      btn.textContent = 'Run pipeline';
      refreshAudit();
    });
  } catch (e) {
    toast(`Failed to start pipeline: ${e.message}`, 'bad');
    btn.disabled = false;
    btn.textContent = 'Run pipeline';
  }
}

// ---- Research input --------------------------------------------------------
function wireResearch() {
  const status = $('#research-status');
  const setStatus = (msg, kind = '') => { status.className = `research-status ${kind}`; status.textContent = msg; };

  $('#research-link-btn').addEventListener('click', async () => {
    const url = $('#research-url').value.trim();
    if (!url) return setStatus('Enter a link first.', 'err');
    setStatus('Fetching & parsing abstract…');
    try {
      const r = await api.researchLink(url);
      if (r.ok) setStatus(`✓ Parsed: "${r.title}". It will feed the next pipeline run.`, 'ok');
      else setStatus(`✗ ${r.error}`, 'err');
    } catch (e) { setStatus(`✗ ${e.message}`, 'err'); }
  });

  $('#research-file').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    setStatus(`Extracting text from ${file.name}…`);
    try {
      const r = await api.researchUpload(file);
      if (r.ok) setStatus(`✓ Parsed ${r.pages || '?'} page(s) of "${r.title}". It will feed the next run.`, 'ok');
      else setStatus(`✗ ${r.error}`, 'err');
    } catch (err) { setStatus(`✗ ${err.message}`, 'err'); }
  });

  $('#research-clear-btn').addEventListener('click', async () => {
    await api.researchClear();
    $('#research-url').value = '';
    $('#research-file').value = '';
    setStatus('Using the built-in illustrative research sample.', '');
  });
}

// ---- Section nav: underline the section currently in view ------------------
function wireSectionNav() {
  const links = [...document.querySelectorAll('.section-nav a')];
  const mark = () => {
    const inView = links.filter((a) => {
      const box = document.querySelector(a.hash).getBoundingClientRect();
      return box.height > 0 && box.top < 180; // hidden panels have no height
    });
    const atEnd = window.innerHeight + window.scrollY >= document.body.scrollHeight - 4;
    const current = atEnd ? links.at(-1) : inView.at(-1) || links[0];
    links.forEach((a) => a.classList.toggle('is-current', a === current));
  };
  window.addEventListener('scroll', mark, { passive: true });
  mark();
}

// ---- Init ------------------------------------------------------------------
async function init() {
  renderPipelineSkeleton();
  renderModes();
  wireAudit();
  wireResearch();
  wireRiskButtons(() => refreshPositions());
  wireGate(() => { refreshPositions(); refreshAudit(); });
  $('#run-btn').addEventListener('click', runPipeline);

  // Load instrument universe into the selector.
  try {
    const { universe, focus } = await api.universe();
    const sel = $('#symbol');
    universe.forEach((u) =>
      sel.append(el('option', { value: u.symbol }, `${u.symbol} · ${u.label}`)));
    if (focus) sel.value = focus; // default to the server's PRIMARY_FOCUS
  } catch (e) {
    toast('Could not load instrument list.', 'bad');
  }

  // If a previous run exists (server kept it), show it; else prompt a run.
  try {
    const last = await api.lastRun();
    if (last && last.strategies) {
      // Mark all pipeline stages done for the restored run.
      document.querySelectorAll('.stage-status').forEach((s) => { s.className = 'stage-status status-done'; s.textContent = 'done'; s.closest('.stage').classList.add('is-done'); });
      renderResult(last);
    }
  } catch { /* no prior run — fine */ }

  refreshPositions();
  refreshAudit();
  startTickLoop(); // harmless when there are no open positions
  wireSectionNav();
  startClock();       // B5 — header session-clock badge
  startWatchPanel();  // B6 — Live Watch panel (polls the watch-loop snapshot)
  startAgentEcosystemPanel();  // Agent ecosystem panel (polls the coordination fabric)
  renderAccounts();   // D9–D12 — Accounts & Prop Rules panel
  wireJournal();      // Daily trading journal controls
  renderDailyJournal(); // Daily trading journal panel
}

init();
