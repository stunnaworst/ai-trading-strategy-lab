// =============================================================================
//  main.js (frontend entry) — Wires the UI together: loads the universe, runs
//  the pipeline (with live SSE), and renders every dashboard panel from the
//  result. Pure vanilla ES modules, no build step.
// =============================================================================
import { api, $, el, toast } from './api.js';
import { renderPipelineSkeleton, streamPipeline } from './pipeline.js';
import { renderAgents, renderVotes, renderHowDecided } from './agents.js';
import { renderStrategies } from './strategies.js';
import { renderPriceChart, initEquityChart } from './charts.js';
import { renderResearchMap } from './researchMap.js';
import {
  refreshPositions, wireRiskButtons, wireGate, openGate, startTickLoop,
} from './trading.js';
import { refreshAudit, wireAudit } from './audit.js';
import { renderModes } from './modes.js';
import { startClock } from './clock.js';
import { startWatchPanel } from './watch.js?v=3';  // ?v bumped when watch.js changes (cache-bust)
import { startAgentEcosystemPanel } from './agentEcosystem.js?v=1';  // live agent coordination fabric
import { renderAccounts } from './accounts.js?v=4';  // ?v bumped when accounts.js changes (cache-bust)
import { renderDailyJournal, wireJournal } from './journal.js?v=1';  // daily trading journal panel

let currentResult = null;

// ---- Data source badge -----------------------------------------------------
function setDataBadge(source, note) {
  const badge = $('#data-badge');
  const map = {
    yahoo: ['tag tag-real', '🟢 REAL · Yahoo Finance (NASDAQ)'],
    synthetic: ['tag tag-synthetic', '🟠 SYNTHETIC (fallback)'],
  };
  const [cls, label] = map[source] || ['badge badge-neutral', '—'];
  badge.className = cls;
  badge.textContent = label;
  badge.title = note || '';
}

// ---- Render a completed run ------------------------------------------------
function renderResult(result) {
  currentResult = result;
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
  btn.textContent = '⏳ Running…';
  renderPipelineSkeleton();
  try {
    const { runId } = await api.runPipeline(symbol, timeframe);
    streamPipeline(runId, (result) => {
      renderResult(result);
      btn.disabled = false;
      btn.textContent = '▶ Run AI Pipeline';
      refreshAudit();
    });
  } catch (e) {
    toast(`Failed to start pipeline: ${e.message}`, 'bad');
    btn.disabled = false;
    btn.textContent = '▶ Run AI Pipeline';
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
    const { universe } = await api.universe();
    const sel = $('#symbol');
    universe.forEach((u) =>
      sel.append(el('option', { value: u.symbol }, `${u.symbol} — ${u.label}`)));
  } catch (e) {
    toast('Could not load instrument list.', 'bad');
  }

  // If a previous run exists (server kept it), show it; else prompt a run.
  try {
    const last = await api.lastRun();
    if (last && last.strategies) {
      // Mark all pipeline stages done for the restored run.
      document.querySelectorAll('.stage-status').forEach((s) => { s.className = 'stage-status status-done'; s.textContent = 'done'; });
      renderResult(last);
    }
  } catch { /* no prior run — fine */ }

  refreshPositions();
  refreshAudit();
  startTickLoop(); // harmless when there are no open positions
  startClock();       // B5 — header session-clock badge
  startWatchPanel();  // B6 — Live Watch panel (polls the watch-loop snapshot)
  startAgentEcosystemPanel();  // Agent ecosystem panel (polls the coordination fabric)
  renderAccounts();   // D9–D12 — Accounts & Prop Rules panel
  wireJournal();      // Daily trading journal controls
  renderDailyJournal(); // Daily trading journal panel
}

init();
