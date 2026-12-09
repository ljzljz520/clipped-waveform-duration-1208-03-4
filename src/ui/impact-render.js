// Comparison-chart rendering for the impact range trial. Everything draws
// from already-aggregated bucket columns or bounded raw windows, so switching
// the candidate range never waits on the network.
import { setupCanvas, COLORS } from './renderer.js';

const CLIP_BAND = 'rgba(255, 93, 93, 0.30)';
const CLIP_EDGE = '#ff5d5d';
const MICRO_BAND = 'rgba(69, 212, 131, 0.10)';
const CANDIDATE = '#4f9fff';

function valueToY(v, min, max, top, bottom) {
  const span = max - min || 1;
  return bottom - ((v - min) / span) * (bottom - top);
}

function yRange(range) {
  const pad = 0.08;
  const span = range.fullScale - range.minValue;
  return { min: range.minValue - span * pad, max: range.fullScale + span * pad };
}

function fmtTick(sampleRate, i) {
  const sec = i / sampleRate;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, '0')}:${s.toFixed(3).padStart(6, '0')}`;
}

function drawColumns(ctx, columns, { min, max, top, bottom, width }) {
  const n = columns.min.length;
  ctx.strokeStyle = COLORS.wave;
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let c = 0; c < n; c++) {
    const x = (c + 0.5) * (width / n);
    const y1 = valueToY(columns.max[c], min, max, top, bottom);
    const y2 = valueToY(columns.min[c], min, max, top, bottom);
    ctx.moveTo(x, y1);
    ctx.lineTo(x, Math.max(y1 + 0.6, y2));
  }
  ctx.stroke();
}

function drawRails(ctx, range, { min, max, top, bottom, width }) {
  const yTop = valueToY(range.fullScale, min, max, top, bottom);
  const yBot = valueToY(range.minValue, min, max, top, bottom);
  ctx.setLineDash([4, 4]);
  ctx.strokeStyle = 'rgba(255,93,93,0.55)';
  ctx.beginPath();
  ctx.moveTo(0, Math.round(yTop) + 0.5);
  ctx.lineTo(width, Math.round(yTop) + 0.5);
  ctx.moveTo(0, Math.round(yBot) + 0.5);
  ctx.lineTo(width, Math.round(yBot) + 0.5);
  ctx.stroke();
  ctx.setLineDash([]);
}

function drawClipBands(ctx, runs, xOf, top, bottom) {
  for (const r of runs) {
    const x0 = xOf(r.first);
    const x1 = xOf(r.last);
    ctx.fillStyle = CLIP_BAND;
    ctx.fillRect(x0, top, Math.max(1.5, x1 - x0), bottom - top);
    ctx.strokeStyle = CLIP_EDGE;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(Math.round(x0) + 0.5, top);
    ctx.lineTo(Math.round(x0) + 0.5, bottom);
    ctx.moveTo(Math.round(x1) + 0.5, top);
    ctx.lineTo(Math.round(x1) + 0.5, bottom);
    ctx.stroke();
  }
}

function drawTimeTicks(ctx, view, sampleRate, { width, height }) {
  ctx.font = '10px ui-monospace, monospace';
  ctx.fillStyle = COLORS.sub;
  ctx.textBaseline = 'bottom';
  const n = 6;
  for (let i = 0; i <= n; i++) {
    const s = view.first + ((view.last - view.first) * i) / n;
    const x = (width * i) / n;
    ctx.textAlign = i === 0 ? 'left' : i === n ? 'right' : 'center';
    ctx.fillText(fmtTick(sampleRate, Math.round(s)), Math.min(Math.max(x, 2), width - 2), height - 2);
  }
  ctx.textAlign = 'left';
}

/**
 * One lane of the side-by-side comparison: both lanes share the same time
 * window, clipped segments are banded in red, the micro-vibration window is
 * tinted, and the trial-selected (candidate) lane carries the blue frame.
 */
export function drawCompareLane(canvas, { range, columns, view, clippedRuns, microWindow, candidate, sampleRate }) {
  const { ctx, width, height } = setupCanvas(canvas);
  ctx.fillStyle = COLORS.bg;
  ctx.fillRect(0, 0, width, height);
  const top = 14;
  const bottom = height - 16;
  const { min, max } = yRange(range);
  const xOf = (s) => ((s - view.first) / (view.last - view.first)) * width;

  if (microWindow) {
    ctx.fillStyle = MICRO_BAND;
    const x0 = Math.max(0, xOf(microWindow.first));
    const x1 = Math.min(width, xOf(microWindow.last));
    ctx.fillRect(x0, top, Math.max(1, x1 - x0), bottom - top);
  }
  drawColumns(ctx, columns, { min, max, top, bottom, width });
  drawRails(ctx, range, { min, max, top, bottom, width });
  drawClipBands(ctx, clippedRuns, xOf, top, bottom);
  drawTimeTicks(ctx, view, sampleRate, { width, height });

  ctx.font = '11px ui-monospace, monospace';
  ctx.textBaseline = 'top';
  ctx.fillStyle = COLORS.text;
  ctx.fillText(range.label, 6, 3);
  ctx.fillStyle = COLORS.sub;
  ctx.textAlign = 'right';
  ctx.fillText(`上限 ${range.fullScale} · 下限 ${range.minValue}`, width - 6, 3);
  ctx.textAlign = 'left';

  if (candidate) {
    ctx.strokeStyle = CANDIDATE;
    ctx.lineWidth = 2;
    ctx.strokeRect(1, 1, width - 2, height - 2);
    const tag = '候选';
    ctx.font = '11px ui-sans-serif, sans-serif';
    const w = ctx.measureText(tag).width + 12;
    ctx.fillStyle = CANDIDATE;
    ctx.fillRect(width - w - 4, height - 20, w, 16);
    ctx.fillStyle = '#06121f';
    ctx.textBaseline = 'middle';
    ctx.fillText(tag, width - w + 2, height - 12);
    ctx.textBaseline = 'alphabetic';
  }
}

/**
 * Raw-sample review of one segment (pre-sign-off). Rail samples are dotted in
 * red and the clipped spans are banded, exactly over the shared time window.
 */
export function drawSegmentDetail(canvas, { range, samples, first, view, clippedRuns, sampleRate }) {
  const { ctx, width, height } = setupCanvas(canvas);
  ctx.fillStyle = COLORS.bg;
  ctx.fillRect(0, 0, width, height);
  const top = 12;
  const bottom = height - 16;
  const { min, max } = yRange(range);
  const n = samples.length;
  const xOf = (s) => ((s - view.first) / (view.last - view.first)) * width;
  const y = (v) => valueToY(v, min, max, top, bottom);

  drawRails(ctx, range, { min, max, top, bottom, width });
  if (n) {
    ctx.strokeStyle = COLORS.wave;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = 0; i < n; i++) {
      const px = xOf(first + i);
      const py = y(samples[i]);
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.stroke();
    ctx.fillStyle = COLORS.rail;
    for (let i = 0; i < n; i++) {
      const v = samples[i];
      if (v !== range.fullScale && v !== range.minValue) continue;
      ctx.fillRect(xOf(first + i) - 1.5, y(v) - 2.5, 3, 5);
    }
  }
  drawClipBands(ctx, clippedRuns, xOf, top, bottom);
  drawTimeTicks(ctx, view, sampleRate, { width, height });

  ctx.font = '11px ui-monospace, monospace';
  ctx.textBaseline = 'top';
  ctx.fillStyle = COLORS.text;
  ctx.fillText(range.label, 6, 3);
  if (!n) {
    ctx.fillStyle = COLORS.sub;
    ctx.font = '12px ui-sans-serif, sans-serif';
    ctx.fillText('在削顶时段表中选择一段回看', 12, height / 2);
  }
}
