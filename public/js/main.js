// =============================================================================
//  main.js (frontend entry) — Wires the UI together: signs the admin in, runs
//  an analysis (with live progress), and renders every dashboard panel from the
//  result. Pure vanilla ES modules, no build step.
// =============================================================================
import { api, $, el, toast } from './api.js?v=4';
import { loadAdmin, wireAdmin, isAdmin } from './admin.js?v=3';
import { startMarketPanel, refreshFeed, pickChart, showTrades } from './market.js?v=4';
import { renderPipelineSkeleton, streamPipeline } from './pipeline.js?v=4';
import { renderAgents, renderVotes, renderHowDecided } from './agents.js?v=4';
import { renderStrategies } from './strategies.js?v=4';
import { startAgentPanel } from './agent.js?v=2';
import { startSizingPanel, refreshSizing } from './sizing.js?v=2';
import { renderResearchMap } from './researchMap.js?v=4';
import { refreshPositions, wireRiskButtons, wireGate, openGate } from './trading.js?v=4';
import { refreshAudit, wireAudit } from './audit.js?v=4';
import { renderModes } from './modes.js?v=4';
import { startClock } from './clock.js?v=4';
import { startWatchPanel } from './watch.js?v=7';
import { startAgentEcosystemPanel } from './agentEcosystem.js?v=5';
import { renderAccounts } from './accounts.js?v=8';
import { renderDailyJournal, wireJournal } from './journal.js?v=4';
// ?v= is bumped on every import whose file changed, so browsers fetch the new one.

// ---- Render a completed run ------------------------------------------------
function renderResult(result) {
  document.body.classList.add('has-run'); // reveals the result panels
  $('#run-label').textContent = `${result.symbol}, ${result.timeframe}, finished ${new Date(result.finishedAt).toLocaleString('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })} ET`;
  renderStrategies(result.strategies, (id) => openGate(id, result.runId));
  renderAgents(result.agents);
  renderVotes(result.votes, result.consensus);
  renderHowDecided(result);
  renderResearchMap(result.researchMap);
  refreshTrading();
}

/** Positions, chart lines, sizes and the audit trail all follow the book. */
async function refreshTrading() {
  const data = await refreshPositions();
  if (data) showTrades(data);
  refreshAudit();
  refreshSizing();
}

// ---- Run the analysis (admin) ----------------------------------------------
async function runAnalysis() {
  const btn = $('#run-btn'), note = $('#run-note');
  const finish = (message, kind) => {
    btn.disabled = false; btn.textContent = 'Run analysis';
    note.textContent = kind === 'bad' ? message : '';
    toast(message, kind);
  };
  btn.disabled = true; btn.textContent = 'Running'; note.textContent = '';
  renderPipelineSkeleton();
  try {
    const { runId } = await api.runPipeline($('#symbol').value, $('#timeframe').value);
    streamPipeline(runId, (result) => {
      renderResult(result);
      const ready = result.strategies.filter((s) => s.signal === 'long').length;
      finish(`Analysis done. ${ready} of ${result.strategies.length} setups have a buy signal.`, 'good');
    }, (message) => finish(message, 'bad'));
  } catch (e) { finish(e.message, 'bad'); }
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
      if (r.ok) setStatus(`✓ Parsed: "${r.title}". It will feed the next analysis.`, 'ok');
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
    try { await api.researchClear(); } catch (e) { return setStatus(e.message, 'err'); }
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
  await loadAdmin(); // first, so every panel draws the right controls once
  renderPipelineSkeleton();
  renderModes();
  wireAudit();
  wireResearch();
  wireJournal();
  wireSectionNav();

  wireRiskButtons(() => { refreshTrading(); renderAccounts(); });
  wireGate(refreshTrading);
  $('#run-btn').addEventListener('click', runAnalysis);

  // The last finished run (kept by the server) is shown to the admin only.
  const showLastRun = async () => {
    if (!isAdmin()) return;
    try {
      const last = await api.lastRun();
      if (!last?.strategies) return;
      document.querySelectorAll('.stage-status').forEach((s) => { s.className = 'stage-status status-done'; s.textContent = 'done'; s.closest('.stage').classList.add('is-done'); });
      renderResult(last);
    } catch { /* no earlier run */ }
  };
  wireAdmin(() => { refreshFeed(); pickChart(); refreshTrading(); renderAccounts(); showLastRun(); });

  try {
    const u = await api.universe();
    $('#symbol').append(...u.universe.map((x) => el('option', { value: x.symbol }, `${x.symbol}: ${x.label}`)));
    $('#timeframe').append(...u.timeframes.map((t) => el('option', { value: t }, `${parseInt(t, 10)}-minute`)));
    $('#symbol').value = u.focus;
    $('#timeframe').value = u.defaultTimeframe;
  } catch { toast('Could not load the contract list.', 'bad'); }

  startMarketPanel();
  startAgentPanel(() => { refreshTrading(); showLastRun(); });
  startSizingPanel();
  startClock();
  startWatchPanel();
  startAgentEcosystemPanel();
  refreshTrading();
  renderAccounts(refreshTrading);
  renderDailyJournal();
  showLastRun();
  setInterval(async () => { const data = await refreshPositions(); if (data) showTrades(data); }, 5_000);
}

init();
