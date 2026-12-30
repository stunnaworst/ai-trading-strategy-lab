// =============================================================================
//  tradeBoxes.js — draws each demo trade on a candle chart the way TradingView's
//  "Long position" tool does: green from entry to target, red from entry to
//  stop, from the bar it opened on to the bar it closed on (or to now).
//  A plug-in ("primitive") for TradingView's Lightweight Charts.
// =============================================================================
const alpha = (hex, a) => `${hex}${Math.round(a * 255).toString(16).padStart(2, '0')}`;

export class TradeBoxes {
  constructor(colors, font) { this.colors = colors; this.font = font; this.trades = []; }

  attached({ chart, series, requestUpdate }) { this.chart = chart; this.series = series; this.redraw = requestUpdate; }
  detached() { this.chart = this.series = this.redraw = null; }

  /** trades: { from, to (bar numbers), entry, stop, target, exit, open, pnl, labels } */
  set(trades) { this.trades = trades; this.redraw?.(); }

  /** Keep the stop and target of every trade in view on the price scale. */
  autoscaleInfo(first, last) {
    const seen = this.trades.filter((t) => t.to >= first && t.from <= last);
    if (!seen.length) return null;
    const prices = seen.flatMap((t) => [t.stop, t.target]);
    return { priceRange: { minValue: Math.min(...prices), maxValue: Math.max(...prices) }, margins: { above: 14, below: 14 } };
  }

  paneViews() {
    return [
      { zOrder: () => 'bottom', renderer: () => ({ draw: (target) => this.paint(target, (...a) => this.zones(...a)) }) },
      { zOrder: () => 'top', renderer: () => ({ draw: (target) => this.paint(target, (...a) => this.lines(...a)) }) },
    ];
  }

  paint(target, how) {
    if (!this.chart) return;
    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      const scale = this.chart.timeScale();
      for (const t of this.trades) {
        const x1 = scale.logicalToCoordinate(t.from);
        const x2 = Math.max(scale.logicalToCoordinate(t.to), x1 + 6);
        const y = (p) => this.series.priceToCoordinate(p);
        const [e, s, g] = [y(t.entry), y(t.stop), y(t.target)];
        if (x2 < 0 || x1 > mediaSize.width || [e, s, g].includes(null)) continue;
        ctx.save(); how(ctx, t, { x1, x2, e, s, g, x: t.open ? null : y(t.exit), width: mediaSize.width }); ctx.restore();
      }
    });
  }

  zones(ctx, t, { x1, x2, e, s, g }) {
    const a = t.open ? 0.2 : 0.13;
    ctx.fillStyle = alpha(this.colors.good, a); ctx.fillRect(x1, g, x2 - x1, e - g);
    ctx.fillStyle = alpha(this.colors.bad, a); ctx.fillRect(x1, e, x2 - x1, s - e);
  }

  lines(ctx, t, { x1, x2, e, s, g, x, width }) {
    const { good, bad, text, bg } = this.colors;
    const line = (y, color, w = 1) => { ctx.strokeStyle = color; ctx.lineWidth = w; ctx.beginPath(); ctx.moveTo(x1, y); ctx.lineTo(x2, y); ctx.stroke(); };
    line(g, good); line(s, bad); line(e, text, 1.5);
    const result = t.pnl >= 0 ? good : bad;
    if (x != null) { // from the entry to where it got out
      ctx.setLineDash([4, 3]); ctx.strokeStyle = result; ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.moveTo(x1, e); ctx.lineTo(x2, x); ctx.stroke(); ctx.setLineDash([]);
      ctx.fillStyle = result; ctx.beginPath(); ctx.arc(x2, x, 3.5, 0, Math.PI * 2); ctx.fill();
    }
    ctx.fillStyle = text; ctx.beginPath(); ctx.arc(x1, e, 3.5, 0, Math.PI * 2); ctx.fill();

    // Labels: the result for a closed trade, all three levels for an open one.
    ctx.font = `600 11px ${this.font}`; ctx.textBaseline = 'middle';
    const tag = (words, y, color) => {
      const w = ctx.measureText(words).width + 12;
      const left = Math.max(4, Math.min(x1, width - w - 4));
      ctx.fillStyle = bg; ctx.fillRect(left, y - 9, w, 18);
      ctx.fillStyle = alpha(color, 0.22); ctx.fillRect(left, y - 9, w, 18);
      ctx.fillStyle = color; ctx.fillText(words, left + 6, y);
    };
    if (t.open) {
      tag(t.labels.target, g - 11, good); tag(t.labels.stop, s + 11, bad);
      if (Math.min(e - g, s - e) > 24) tag(t.labels.entry, e, text);
    } else tag(t.labels.result, g - 11, result);
  }
}
