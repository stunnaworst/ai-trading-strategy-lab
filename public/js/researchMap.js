// =============================================================================
//  researchMap.js (frontend) — Hand-written SVG network linking research →
//  strategies → instrument. Custom SVG (no library) for maximum editability.
//  Layout: research on the left, strategies stacked in the middle, symbol right.
// =============================================================================
import { $ } from './api.js?v=2';

const NS = 'http://www.w3.org/2000/svg';

const COLORS = {
  research: '#b0a4f5',
  strategy: '#74aaff',
  symbol: '#45c28e',
};

function svgEl(tag, attrs = {}) {
  const n = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  return n;
}

export function renderResearchMap(map) {
  const root = $('#research-map');
  root.innerHTML = '';
  const W = 560, H = 340;
  const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': 'Research map' });

  const strategies = map.nodes.filter((n) => n.type === 'strategy');
  const research = map.nodes.find((n) => n.type === 'research');
  const symbol = map.nodes.find((n) => n.type === 'symbol');

  // Assign coordinates.
  const pos = {};
  pos[research.id] = { x: 80, y: H / 2 };
  pos[symbol.id] = { x: W - 80, y: H / 2 };
  const gap = (H - 40) / Math.max(strategies.length, 1);
  strategies.forEach((s, i) => { pos[s.id] = { x: W / 2, y: 30 + gap * i + gap / 2 }; });

  // Edges first (so nodes sit on top).
  for (const e of map.edges) {
    const a = pos[e.from], b = pos[e.to];
    if (!a || !b) continue;
    svg.append(svgEl('line', { x1: a.x, y1: a.y, x2: b.x, y2: b.y, class: 'rm-edge' }));
  }

  // Nodes.
  for (const n of map.nodes) {
    const p = pos[n.id];
    if (!p) continue;
    const g = svgEl('g', { class: 'rm-node' });
    const isMid = n.type === 'strategy';
    const r = isMid ? 7 : 11;
    g.append(svgEl('circle', { cx: p.x, cy: p.y, r, fill: COLORS[n.type], 'fill-opacity': '0.9', stroke: COLORS[n.type], 'stroke-width': '2', 'stroke-opacity': '0.3' }));
    const label = svgEl('text', {
      x: n.type === 'symbol' ? p.x - 16 : (isMid ? p.x + 12 : p.x + 16),
      y: p.y + 4,
      'text-anchor': n.type === 'symbol' ? 'end' : 'start',
    });
    label.textContent = truncate(n.label, isMid ? 22 : 26);
    g.append(label);
    svg.append(g);
  }

  root.append(svg);
}

function truncate(s, n) { s = String(s || ''); return s.length > n ? s.slice(0, n) + '…' : s; }
