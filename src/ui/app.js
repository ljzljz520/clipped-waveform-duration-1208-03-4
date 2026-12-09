// Browser wiring: gestures -> sample selections -> exact measurement -> render.
import { Session, DETAIL_MAX_SAMPLES } from '../core/session.js';
import { fmtDuration, fmtCount, fmtInteger, fmtSeconds } from './format.js';
import { config } from './config.js';
import { drawOverview, drawBandStrip, drawDetail } from './renderer.js';

const $ = (id) => document.getElementById(id);
const els = Object.fromEntries(
  [
    'examples', 'btn-load', 'btn-reload', 'btn-jump', 'btn-apply', 'btn-clear',
    'sel-first', 'sel-last', 'status-text', 'progress-bar', 'meta',
    'band-title', 'band-info', 'overview', 'band', 'detail', 'detail-caption',
    'verdict', 'metric-duration', 'metric-count', 'plateau-start',
    'plateau-start-time', 'plateau-end', 'plateau-end-time', 'plateau-length',
    'flat-in-box', 'value', 'ticks', 'outside', 'metric-bands', 'box-max',
    'box-max-note',
  ].map((id) => [id, document.getElementById(id)]),
);

const state = {
  session: null,
  loading: null,
  selection: null,
  measure: null,
  view: null,
  detail: null,
  detailFirst: 0,
  bandIdx: -1,
};

const OVERVIEW_COLUMNS = 1400;

function setStatus(text, progress) {
  if (els['status-text']) els['status-text'].textContent = text;
  if (progress != null && els['progress-bar']) els['progress-bar'].style.width = `${Math.round(progress * 100)}%`;
}

function fail(err) {
  console.error(err);
  setStatus(`载入失败：${err.message}`, 0);
  els.verdict.className = 'verdict idle';
  els.verdict.textContent = '载入失败';
}

async function loadRecord() {
  if (state.loading) return state.loading;
  if (state.session) state.session.destroy();
  state.session = null;
  state.measure = null;
  state.selection = null;
  state.detail = null;
  state.bandIdx = -1;
  state.view = null;
  setStatus('正在载入记录…', 0);
  els['btn-load'].disabled = true;
  els['btn-reload'].disabled = true;

  state.loading = (async () => {
    try {
      const session = await Session.load({
        manifestUrl: `${config.dataDir}manifest.json`,
        baseDir: config.dataDir,
        onProgress: (p) => {
          setStatus(`载入记录… ${Math.round(p * 100)}%`, p);
        },
      });
      state.session = session;
      state.bandIdx = 0;
      state.view = { first: session.manifest.bands[0].first, last: session.manifest.bands[0].last };
      buildExampleSelect(session.manifest);
      els['btn-load'].disabled = true;
      els['btn-load'].textContent = '已载入';
      els['btn-reload'].disabled = false;
      els.meta.textContent = `${fmtCount(session.manifest.totalSamples)} 点 · ${session.manifest.sampleRate} Hz · ${session.manifest.bands.length} 条带 · ${fmtCount(session.runCount)} 段贴限`;
      const ex = session.manifest.examples[0];
      if (ex && !state.selection) await applySelection(ex.select[0], ex.select[1], { render: false });
      setStatus('就绪', 1);
      await renderAll({ reloadDetail: true });
      return session;
    } catch (err) {
      fail(err);
      els['btn-load'].disabled = false;
      els['btn-load'].textContent = '重新载入';
      throw err;
    } finally {
      state.loading = null;
    }
  })();
  return state.loading;
}

function buildExampleSelect(manifest) {
  els.examples.innerHTML = '';
  const opt0 = document.createElement('option');
  opt0.value = '';
  opt0.textContent = '（选择示例选区）';
  els.examples.append(opt0);
  for (const ex of manifest.examples) {
    const o = document.createElement('option');
    o.value = ex.id;
    o.textContent = ex.label;
    o.title = ex.note;
    els.examples.append(o);
  }
  els.examples.disabled = false;
}

async function applySelection(rawFirst, rawLast, { render = true, focusBand = true } = {}) {
  if (!state.session) return;
  const sel = state.session.normalize(rawFirst, rawLast);
  state.selection = sel;
  if (sel.empty) {
    state.measure = null;
    if (render) await renderAll();
    return;
  }
  state.measure = state.session.measure(sel);
  if (focusBand) {
    const idx = state.session.manifest.bands.findIndex((b) => b.first <= sel.first && sel.first < b.last);
    if (idx >= 0) state.bandIdx = idx;
    state.view = { first: state.session.manifest.bands[state.bandIdx].first, last: state.session.manifest.bands[state.bandIdx].last };
  }
  els['sel-first'].value = sel.first;
  els['sel-last'].value = sel.last;
  if (render) await renderAll({ reloadDetail: true });
}

async function jumpToBand() {
  if (!state.session || !state.selection) return;
  const idx = state.session.manifest.bands.findIndex((b) => b.first <= state.selection.first && state.selection.first < b.last);
  if (idx >= 0) state.bandIdx = idx;
  const b = state.session.manifest.bands[state.bandIdx];
  state.view = { first: b.first, last: b.last };
  await renderAll({ reloadDetail: true });
  document.querySelector('.band-panel')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

async function renderAll({ reloadDetail = false } = {}) {
  if (!state.session) return;
  const m = state.measure;
  drawOverview(els.overview, {
    manifest: state.session.manifest,
    columns: state.session.bucketColumns(0, state.session.manifest.totalSamples, OVERVIEW_COLUMNS),
    selection: state.selection,
    view: state.view,
    run: m && m.saturated ? m : null,
  });
  renderBand(m);
  await renderDetail(reloadDetail);
  renderResult();
  els['btn-jump'].disabled = !state.selection || state.selection.empty;
}

function renderBand(m) {
  const s = state.session;
  const b = s.manifest.bands[state.bandIdx];
  const view = state.view ?? { first: b.first, last: b.last };
  els['band-title'].textContent = `当前带：${b.label}（${b.id}）`;
  els['band-info'].textContent = `#${fmtInteger(view.first)} … #${fmtInteger(view.last)}${b.device ? ` · ${b.device} · ${b.channel}` : ''}`;
  const width = Math.max(400, Math.round(els.band.clientWidth));
  drawBandStrip(els.band, {
    manifest: s.manifest,
    columns: s.bucketColumns(view.first, view.last, width),
    selection: state.selection,
    run: m && m.saturated ? m : null,
  });
}

async function renderDetail(reload) {
  const s = state.session;
  if (!s || !state.selection || state.selection.empty) {
    state.detail = null;
    state.detailFirst = 0;
    drawDetail(els.detail, { manifest: s.manifest, samples: new Int32Array(0), first: 0 });
    els['detail-caption'].textContent = '—';
    return;
  }
  const pad = Math.min(600, Math.floor((state.selection.last - state.selection.first) * 0.15) + 8);
  const first = Math.max(0, state.selection.first - pad);
  const last = Math.min(s.manifest.totalSamples, state.selection.last + pad, first + DETAIL_MAX_SAMPLES);
  if (!state.detail || reload || state.detailFirst !== first || state.detail.length !== last - first) {
    try {
      state.detail = await s.readSamples(first, last);
      state.detailFirst = first;
    } catch (err) {
      console.error(err);
      state.detail = null;
    }
  }
  const m = state.measure;
  drawDetail(els.detail, {
    manifest: s.manifest,
    samples: state.detail ?? new Int32Array(0),
    selection: state.selection,
    run: m && m.saturated ? m : null,
    first: state.detailFirst,
  });
  els['detail-caption'].textContent = `#${fmtInteger(state.detailFirst)} … #${fmtInteger(state.detailFirst + (state.detail?.length ?? 0))}`;
}

function renderResult() {
  const s = state.session;
  const m = state.measure;
  const blank = () => {
    for (const id of ['metric-duration', 'metric-count', 'plateau-start', 'plateau-start-time', 'plateau-end', 'plateau-end-time', 'plateau-length', 'flat-in-box', 'value', 'ticks', 'outside', 'metric-bands', 'box-max', 'box-max-note']) els[id].textContent = '—';
    els.verdict.className = 'verdict idle';
    els.verdict.textContent = state.selection?.empty ? '空选区' : '待选区';
  };
  if (!s || !m) return blank();

  // duration is the in-box intersection, never the whole plateau
  els['metric-duration'].textContent = fmtDuration(m.saturated ? m.spanNs : m.totalNs);
  els['metric-count'].textContent = m.saturated
    ? `框内 ${fmtCount(m.count)} 点 · 其中贴限 ${fmtCount(m.flatTogether)} 点 · ${fmtSeconds(m.saturated ? m.spanNs : m.totalNs)}`
    : `框内 ${fmtCount(m.count)} 点 · 无贴限样本 · ${fmtSeconds(m.totalNs)}`;

  if (m.saturated) {
    els.verdict.className = 'verdict saturated';
    els.verdict.textContent = m.rail === 'top' ? '饱和 · 贴上限' : '饱和 · 贴下限';
  } else {
    els.verdict.className = 'verdict clean';
    els.verdict.textContent = '未饱和';
  }

  const per = s.manifest.sampleRate;
  els['plateau-start'].textContent = m.saturated ? `#${fmtInteger(m.plateauFirst)}` : '—';
  els['plateau-end'].textContent = m.saturated ? `#${fmtInteger(m.plateauLast)}` : '—';
  els['plateau-start-time'].textContent = m.saturated ? fmtDuration(Math.round(m.plateauFirst * 1e9 / per)) : '—';
  els['plateau-end-time'].textContent = m.saturated ? fmtDuration(Math.round(m.plateauLast * 1e9 / per)) : '—';
  els['plateau-length'].textContent = m.saturated
    ? `${fmtDuration(m.plateauNs)} · ${fmtCount(m.plateauLast - m.plateauFirst)} 点`
    : '—';
  els['flat-in-box'].textContent = m.saturated ? `${fmtDuration(m.spanNs)} · ${fmtCount(m.flatTogether)} 点` : '—';
  els.value.textContent = m.saturated ? fmtInteger(m.value) : '—';

  const maxInBox = s.rangeMax(state.selection.first, state.selection.last);
  if (maxInBox != null) {
    els['box-max'].textContent = fmtInteger(maxInBox);
    const dTop = s.manifest.fullScale - maxInBox;
    const dBot = maxInBox - s.manifest.minValue;
    const near = Math.min(dTop, dBot);
    els['box-max-note'].textContent = `距上限 ${dTop} 刻度 · 距下限 ${dBot} 刻度`;
    els.ticks.textContent = m.saturated ? '0（贴限）' : `${fmtInteger(near)} 刻度`;
  } else {
    els['box-max'].textContent = '—';
    els['box-max-note'].textContent = '—';
    els.ticks.textContent = '—';
  }

  if (m.saturated) {
    const left = Math.max(0, state.selection.first - m.plateauFirst);
    const right = Math.max(0, m.plateauLast - state.selection.last);
    els.outside.textContent = `${fmtCount(left)} / ${fmtCount(right)} 点`;
  } else {
    els.outside.textContent = '—';
  }
  els['metric-bands'].textContent =
    m.bands.map((b) => `${b.label} [${fmtInteger(b.overlapFirst)}→${fmtInteger(b.overlapLast)}]`).join('，') || '—';
}

/* ---- gestures ---- */

function attachDrag(canvas, onSelect) {
  let startFrac = null;
  let lastFrac = null;
  const fracOf = (clientX) => {
    const rect = canvas.getBoundingClientRect();
    return Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
  };
  const toSample = (frac) => {
    if (!state.session) return 0;
    if (canvas === els.overview) return Math.round(frac * state.session.manifest.totalSamples);
    const v = state.view ?? state.session.manifest.bands[state.bandIdx];
    return Math.round(v.first + frac * (v.last - v.first));
  };
  const finish = (commit) => {
    if (startFrac == null) return;
    const a = Math.min(startFrac, lastFrac);
    const b = Math.max(startFrac, lastFrac);
    startFrac = null;
    lastFrac = null;
    if (b - a <= 0) {
      const span = canvas === els.overview ? state.session.manifest.totalSamples : (state.view.last - state.view.first);
      const w = Math.max(1, Math.round(span / 500));
      onSelect(toSample(a), toSample(a) + w, commit);
    } else {
      onSelect(toSample(a), toSample(b), commit);
    }
  };
  canvas.addEventListener('pointerdown', (e) => {
    if (!state.session) return;
    canvas.setPointerCapture(e.pointerId);
    startFrac = lastFrac = fracOf(e.clientX);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (startFrac == null) return;
    lastFrac = fracOf(e.clientX);
    const a = Math.min(startFrac, lastFrac);
    const b = Math.max(startFrac, lastFrac);
    onSelect(toSample(a), toSample(b), false);
  });
  canvas.addEventListener('pointerup', (e) => {
    if (startFrac == null) return;
    lastFrac = fracOf(e.clientX);
    finish(true);
  });
  canvas.addEventListener('pointercancel', () => { startFrac = null; lastFrac = null; });
}

// Preview (commit=false) re-renders cheaply; commit focuses the band.
attachDrag(els.overview, (a, b, commit) => applySelection(a, b, { focusBand: commit, render: true }));
attachDrag(els.band, (a, b, commit) => applySelection(a, b, { focusBand: commit, render: true }));

/* ---- controls ---- */

els['btn-load'].addEventListener('click', () => loadRecord());
els['btn-reload'].addEventListener('click', () => loadRecord());
els['btn-jump'].addEventListener('click', () => jumpToBand());
els['btn-apply'].addEventListener('click', () => {
  const a = Number(els['sel-first'].value);
  const b = Number(els['sel-last'].value);
  if (Number.isFinite(a) && Number.isFinite(b)) applySelection(a, b, { focusBand: true });
});
els['btn-clear'].addEventListener('click', () => {
  state.selection = null;
  state.measure = null;
  renderAll();
});
els.examples.addEventListener('change', () => {
  const ex = state.session?.manifest.examples.find((e) => e.id === els.examples.value);
  if (ex) applySelection(ex.select[0], ex.select[1], { focusBand: true });
});

/* ---- test / automation API ---- */

globalThis.__WV = {
  load: loadRecord,
  get ready() { return !!state.session; },
  get session() { return state.session; },
  get state() { return state; },
  measure(first, last) {
    const sel = state.session.normalize(first, last);
    return state.session.measure(sel);
  },
  select(first, last) { return applySelection(first, last, { focusBand: true }); },
  jump() { return jumpToBand(); },
  bench(n = 1000) {
    const s = state.session;
    const total = s.manifest.totalSamples;
    const widths = [8000, 8000, 8000, 120000, 240000];
    const t0 = performance.now();
    let saturated = 0;
    for (let i = 0; i < n; i++) {
      const w = widths[i % widths.length];
      const a = Math.floor(((i * 2654435761) % 4294967296) % (total - w - 1));
      const m = s.measure(s.normalize(a, a + w));
      if (m.saturated) saturated++;
    }
    const elapsed = performance.now() - t0;
    return { n, elapsedMs: elapsed, perCallUs: (elapsed * 1000) / n, saturated };
  },
};

if (config.autoLoad) loadRecord().catch(() => {});
