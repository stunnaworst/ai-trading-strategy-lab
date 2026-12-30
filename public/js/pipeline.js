// =============================================================================
//  pipeline.js (frontend) — Renders the 7-stage pipeline and consumes the
//  Server-Sent Events stream, updating stage status + log lines live.
// =============================================================================
import { $, el } from './api.js?v=2';

const STAGES = [
  { key: 'ingest', name: 'TradingView bars' },
  { key: 'research', name: 'Research' },
  { key: 'strategy', name: 'Setups' },
  { key: 'risk', name: 'Risk checks' },
  { key: 'voting', name: 'Agent votes' },
  { key: 'deploy', name: 'Your approval' },
  { key: 'monitor', name: 'Monitoring' },
];

/** Build the initial (all-queued) pipeline UI. */
export function renderPipelineSkeleton() {
  const root = $('#pipeline');
  root.innerHTML = '';
  STAGES.forEach((s, i) => {
    root.append(
      el('div', { class: 'stage', id: `stage-${s.key}`, 'data-key': s.key }, [
        el('div', { class: 'stage-head' }, [
          el('span', { class: 'stage-num' }, String(i + 1)),
          el('span', { class: 'stage-name' }, s.name),
          el('span', { class: 'stage-status status-queued', id: `status-${s.key}` }, 'queued'),
        ]),
        el('div', { class: 'stage-logs', id: `logs-${s.key}` }),
      ])
    );
  });
}

function setStageStatus(key, status) {
  const stage = $(`#stage-${key}`);
  const badge = $(`#status-${key}`);
  if (!stage || !badge) return;
  stage.classList.remove('is-running', 'is-done');
  badge.className = `stage-status status-${status}`;
  badge.innerHTML = status === 'running'
    ? '<span class="spinner" aria-hidden="true"></span> running'
    : status;
  if (status === 'running') stage.classList.add('is-running');
  if (status === 'done') stage.classList.add('is-done');
}

function addLog(key, line) {
  const logs = $(`#logs-${key}`);
  if (!logs) return;
  const node = el('div', { class: 'log-line' }, `› ${line}`);
  logs.append(node);
  logs.scrollTop = logs.scrollHeight;
}

/**
 * Run the pipeline: POST to start, then open an SSE stream and wire events.
 * @param {object} startInfo { runId }
 * @param {function} onDone  called with the final result object
 * @param {function} onFail  called with a message if the run or connection fails
 */
export function streamPipeline(runId, onDone, onFail) {
  renderPipelineSkeletonIfNeeded();
  const es = new EventSource(`/api/pipeline/stream/${runId}`);

  es.onmessage = (e) => {
    let evt;
    try { evt = JSON.parse(e.data); } catch { return; }
    switch (evt.type) {
      case 'snapshot':
        evt.stages.forEach((s) => {
          setStageStatus(s.key, s.status);
          (s.logs || []).forEach((l) => addLog(s.key, l.line));
        });
        break;
      case 'stage':
        setStageStatus(evt.stage, evt.status);
        break;
      case 'log':
        addLog(evt.stage, evt.entry.line);
        break;
      case 'done':
        es.close();
        onDone(evt.result);
        break;
      case 'error':
        es.close();
        addLog('ingest', `ERROR: ${evt.message}`);
        onFail(evt.message);
        break;
    }
  };
  es.onerror = () => { es.close(); onFail('Connection to the run was lost.'); };
  return es;
}

function renderPipelineSkeletonIfNeeded() {
  if (!$('#stage-ingest')) renderPipelineSkeleton();
}
