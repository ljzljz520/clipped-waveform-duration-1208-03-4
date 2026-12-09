// Canvas drawing. All functions take already-aggregated column data or a raw
// sample view, so nothing here touches the network or the full record.
const DPR = () => Math.min(globalThis.devicePixelRatio || 1, 2);

export function setupCanvas(canvas) {
  const cssW = Math.max(1, Math.round(canvas.clientWidth));
  const cssH = Math.max(1, Math.round(canvas.clientHeight));
  const dpr = DPR();
  if (canvas.width !== Math.round(cssW * dpr) || canvas.height !== Math.round(cssH * dpr)) {
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, width: cssW, height: cssH };
}

const COLORS = {
  bg: '#0d1117',
  grid: '#1b2432',
  wave: '#5fa8ff',
  waveHi: '#a9d1ff',
  rail: '#ff5d5d',
  sel: 'rgba(255, 183, 77, 0.16)',
  selEdge: '#ffb74d',
  plateauEdge: '#ff5d5d',
  viewWindow: 'rgba(120, 200, 255, 0.10)',
  text: '#c8d3e3',
  sub: '#7d8ca3',
};

export { COLORS };

function valueToY(v, min, max, top, bottom) {
  const span = max - min || 1;
  return bottom - ((v - min) / span) * (bottom - top);
}

function niceRange(manifest, columns) {
  // Fix the vertical axis to the meter range so a flat top at full scale
  // sits exactly on the dashed rail line.
  const pad = 0.08;
  const min = manifest.minValue;
  const max = manifest.fullScale;
  const span = max - min;
  return { min: min - span * pad, max: max + span * pad, minV: min, maxV: max };
}

export function drawOverview(canvas, { manifest, columns, selection, view, run }) {
  const { ctx, width, height } = setupCanvas(canvas);
  ctx.fillStyle = COLORS.bg;
  ctx.fillRect(0, 0, width, height);
  const top = 10;
  const bottom = height - 10;
  const { min, max, minV, maxV } = niceRange(manifest, columns);

  // grid lines at rails
  ctx.strokeStyle = COLORS.grid;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, top);
  ctx.lineTo(width, bottom);
  ctx.stroke();

  drawColumns(ctx, columns, { min, max, top, bottom, width, fullScale: manifest.fullScale, minValue: manifest.minValue });

  // current view bracket
  if (view) {
    const x0 = ((view.first - columns.first) / (columns.last - columns.first)) * width;
    const x1 = ((view.last - columns.first) / (columns.last - columns.first)) * width;
    ctx.fillStyle = COLORS.viewWindow;
    ctx.fillRect(x0, 0, Math.max(2, x1 - x0), height);
    ctx.strokeStyle = 'rgba(120,200,255,0.5)';
    ctx.strokeRect(x0 + 0.5, 0.5, Math.max(1, x1 - x0), height - 1);
  }
  drawSelectionOverlay(ctx, columns, selection, width, height);
  drawRailLabels(ctx, manifest, { min, max, top, bottom, width, height });
  if (run) drawRunMarker(ctx, columns, run, width, 0, height);
}

function drawColumns(ctx, columns, { min, max, top, bottom, width, fullScale, minValue }) {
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

  // saturation tint, exact at bucket resolution
  for (let c = 0; c < n; c++) {
    if (!columns.sat[c]) continue;
    const x = c * (width / n);
    const w = width / n + 0.5;
    ctx.fillStyle = 'rgba(255, 93, 93, 0.22)';
    ctx.fillRect(x, top, w, bottom - top);
  }
}

function drawSelectionOverlay(ctx, columns, selection, width, height) {
  if (!selection || selection.empty) return;
  const span = columns.last - columns.first || 1;
  const x0 = clamp01((selection.first - columns.first) / span) * width;
  const x1 = clamp01((selection.last - columns.first) / span) * width;
  ctx.fillStyle = COLORS.sel;
  ctx.fillRect(x0, 0, Math.max(1, x1 - x0), height);
  ctx.strokeStyle = COLORS.selEdge;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(Math.round(x0) + 0.5, 0);
  ctx.lineTo(Math.round(x0) + 0.5, height);
  ctx.moveTo(Math.round(x1) + 0.5, 0);
  ctx.lineTo(Math.round(x1) + 0.5, height);
  ctx.stroke();
}

function drawRunMarker(ctx, columns, run, width, top, bottom) {
  const span = columns.last - columns.first || 1;
  const sx = clamp01((run.plateauFirst - columns.first) / span) * width;
  const ex = clamp01((run.plateauLast - columns.first) / span) * width;
  ctx.strokeStyle = COLORS.plateauEdge;
  ctx.setLineDash([3, 3]);
  ctx.beginPath();
  ctx.moveTo(Math.round(sx) + 0.5, top);
  ctx.lineTo(Math.round(sx) + 0.5, bottom);
  ctx.moveTo(Math.round(ex) + 0.5, top);
  ctx.lineTo(Math.round(ex) + 0.5, bottom);
  ctx.stroke();
  ctx.setLineDash([]);
}

function drawRailLabels(ctx, manifest, { min, max, top, bottom, width, height }) {
  const yTop = valueToY(manifest.fullScale, min, max, top, bottom);
  const yBot = valueToY(manifest.minValue, min, max, top, bottom);
  ctx.setLineDash([4, 4]);
  ctx.strokeStyle = 'rgba(255,93,93,0.55)';
  ctx.beginPath();
  ctx.moveTo(0, Math.round(yTop) + 0.5);
  ctx.lineTo(width, Math.round(yTop) + 0.5);
  ctx.moveTo(0, Math.round(yBot) + 0.5);
  ctx.lineTo(width, Math.round(yBot) + 0.5);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.font = '10px ui-monospace, monospace';
  ctx.fillStyle = COLORS.sub;
  ctx.textBaseline = 'bottom';
  ctx.fillText(`上限 ${manifest.fullScale}`, 4, yTop - 2);
  ctx.textBaseline = 'top';
  ctx.fillText(`下限 ${manifest.minValue}`, 4, yBot + 2);
}

export function drawBandStrip(canvas, { manifest, columns, selection, run }) {
  const { ctx, width, height } = setupCanvas(canvas);
  ctx.fillStyle = COLORS.bg;
  ctx.fillRect(0, 0, width, height);
  const top = 12;
  const bottom = height - 12;
  const { min, max } = niceRange(manifest, columns);
  drawColumns(ctx, columns, { min, max, top, bottom, width, fullScale: manifest.fullScale, minValue: manifest.minValue });
  drawRailLabels(ctx, manifest, { min, max, top, bottom, width, height });
  drawSelectionOverlay(ctx, columns, selection, width, height);
  if (run) drawRunMarker(ctx, columns, run, width, 0, height);
  drawTicks(ctx, columns, manifest, { top, bottom, width, height });
}

function drawTicks(ctx, columns, manifest, { top, bottom, width, height }) {
  ctx.font = '10px ui-monospace, monospace';
  ctx.textBaseline = 'bottom';
  const n = 6;
  for (let i = 0; i <= n; i++) {
    const s = columns.first + ((columns.last - columns.first) * i) / n;
    const x = (width * i) / n;
    const label = fmtSample(manifest, Math.round(s));
    ctx.textAlign = i === 0 ? 'left' : i === n ? 'right' : 'center';
    ctx.fillText(label, clamp(x, 2, width - 2), height - 2);
  }
  ctx.textAlign = 'left';
  // range caption, so the band's extent is readable regardless of tick spacing
  ctx.fillStyle = COLORS.text;
  ctx.font = '10px ui-monospace, monospace';
  ctx.textAlign = 'right';
  ctx.fillText(`#${columns.first} … #${columns.last}`, width - 2, 10);
  ctx.textAlign = 'left';
}

function fmtSample(manifest, i) {
  const sec = i / manifest.sampleRate;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, '0')}:${s.toFixed(3).padStart(6, '0')}`;
}

export function drawDetail(canvas, { manifest, samples, selection, run, first }) {
  const { ctx, width, height } = setupCanvas(canvas);
  ctx.fillStyle = COLORS.bg;
  ctx.fillRect(0, 0, width, height);
  const top = 12;
  const bottom = height - 20;
  const { min, max } = niceRange(manifest);
  const n = samples.length;
  if (!n) {
    ctx.fillStyle = COLORS.sub;
    ctx.font = '12px ui-sans-serif, sans-serif';
    ctx.fillText('在“当前带”上拖拽框选一段', 12, height / 2);
    return;
  }
  const xOf = (i) => (i / Math.max(1, n - 1)) * (width - 2) + 1;
  const y = (v) => valueToY(v, min, max, top, bottom);

  // selection wash behind the trace
  if (selection && !selection.empty) {
    const a = clamp01((selection.first - first) / n) * width;
    const b = clamp01((selection.last - first) / n) * width;
    ctx.fillStyle = COLORS.sel;
    ctx.fillRect(a, 0, Math.max(1, b - a), height);
  }

  // rail dash
  ctx.setLineDash([4, 4]);
  ctx.strokeStyle = 'rgba(255,93,93,0.55)';
  ctx.beginPath();
  ctx.moveTo(0, Math.round(y(manifest.fullScale)) + 0.5);
  ctx.lineTo(width, Math.round(y(manifest.fullScale)) + 0.5);
  ctx.moveTo(0, Math.round(y(manifest.minValue)) + 0.5);
  ctx.lineTo(width, Math.round(y(manifest.minValue)) + 0.5);
  ctx.stroke();
  ctx.setLineDash([]);

  // raw trace
  ctx.strokeStyle = COLORS.wave;
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let i = 0; i < n; i++) {
    const px = xOf(i);
    const py = y(samples[i]);
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.stroke();

  // rail samples in red, widened so isolated contacts are visible
  ctx.fillStyle = COLORS.rail;
  for (let i = 0; i < n; i++) {
    const v = samples[i];
    if (v !== manifest.fullScale && v !== manifest.minValue) continue;
    ctx.fillRect(xOf(i) - 1.5, y(v) - 2.5, 3, 5);
  }

  // measured plateau edges
  if (run) {
    const sx = clamp01((run.plateauFirst - first) / n) * width;
    const ex = clamp01((run.plateauLast - first) / n) * width;
    ctx.strokeStyle = COLORS.plateauEdge;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(Math.round(sx) + 0.5, top);
    ctx.lineTo(Math.round(sx) + 0.5, bottom);
    ctx.moveTo(Math.round(ex) + 0.5, top);
    ctx.lineTo(Math.round(ex) + 0.5, bottom);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.font = '10px ui-monospace, monospace';
    ctx.fillStyle = COLORS.plateauEdge;
    ctx.textBaseline = 'bottom';
    ctx.textAlign = sx < width / 2 ? 'left' : 'right';
    ctx.fillText(`起点 #${run.plateauFirst}`, sx + (ctx.textAlign === 'left' ? 3 : -3), top + 12);
    ctx.fillText(`终点 #${run.plateauLast}`, ex + (ctx.textAlign === 'left' ? 3 : -3), bottom - 2);
    ctx.textAlign = 'left';
  }

  // window range caption
  ctx.font = '10px ui-monospace, monospace';
  ctx.fillStyle = COLORS.sub;
  ctx.textBaseline = 'bottom';
  ctx.fillText(`细节窗口 #${first} … #${first + n}`, 8, height - 4);
}

function clamp01(x) { return x < 0 ? 0 : x > 1 ? 1 : x; }
function clamp(x, a, b) { return x < a ? a : x > b ? b : x; }
