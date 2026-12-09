// Impact range trial-selection and sign-off: browser wiring.
// The candidate switch path is fully synchronous — it renders the complete
// comparison chart from the in-memory bucket/run indices, never the network.
import { ImpactSession, DETAIL_MAX_SAMPLES } from '../core/impact.js';
import { fmtDuration, fmtCount, fmtInteger } from './format.js';
import { drawCompareLane, drawSegmentDetail } from './impact-render.js';

const q = new URLSearchParams(globalThis.location?.search ?? '');
const dataDir = q.get('data') ?? './data-impact/';
const autoLoad = (q.get('load') ?? '1') !== '0';

const $ = (id) => document.getElementById(id);
const els = Object.fromEntries(
  [
    'impact-id', 'btn-load', 'btn-reload', 'status-text', 'progress-bar', 'meta',
    'cand-high', 'cand-low', 'rec-badge', 'cmp-high', 'cmp-low',
    'btn-view-impact', 'btn-view-all', 'view-caption',
    'range-metrics', 'recommendation', 'clip-table',
    'seg-high', 'seg-low', 'seg-caption',
    'cal-table', 'cal-verdict',
    'verifier', 'sign-range', 'btn-sign', 'btn-retrieve', 'sign-state', 'sign-result', 'retrieve-result',
  ].map((id) => [id, $(id)]),
);

const state = {
  session: null,
  loading: null,
  candidate: null,
  view: null,
  comparison: null,
  detail: null,
  signed: null,
};

function setStatus(text, progress) {
  if (els['status-text']) els['status-text'].textContent = text;
  if (progress != null && els['progress-bar']) els['progress-bar'].style.width = `${Math.round(progress * 100)}%`;
}

function fail(err) {
  console.error(err);
  setStatus(`载入失败：${err.message}`, 0);
}

async function loadRecord() {
  if (state.loading) return state.loading;
  if (state.session) state.session.destroy();
  state.session = null;
  state.comparison = null;
  state.detail = null;
  state.signed = null;
  state.candidate = null;
  setStatus('正在载入双档实录…', 0);
  els['btn-load'].disabled = true;
  els['btn-reload'].disabled = true;

  state.loading = (async () => {
    try {
      const session = await ImpactSession.load({
        manifestUrl: `${dataDir}manifest.json`,
        baseDir: dataDir,
        onProgress: (p, rangeId) => setStatus(`载入 ${rangeId === 'done' ? '完成' : `${rangeId} 档`}… ${Math.round(p * 100)}%`, p),
      });
      state.session = session;
      state.comparison = session.compare();
      const rec = state.comparison.recommendation;
      state.candidate = rec.rangeId ?? session.rangeIds[0];
      state.view = { first: session.manifest.impact.windowFirst, last: session.manifest.impact.windowLast };

      els['impact-id'].textContent = `${session.manifest.impactId} · 同次冲击双档实录`;
      els.meta.textContent = `每档 ${fmtCount(session.manifest.samplesPerRange)} 点 · ${session.manifest.sampleRate} Hz · ${session.manifest.calibrations.length} 组校准记录`;
      els['btn-load'].textContent = '已载入';
      els['btn-reload'].disabled = false;
      els['btn-view-impact'].disabled = false;
      els['btn-view-all'].disabled = false;
      els['cand-high'].disabled = false;
      els['cand-low'].disabled = false;

      renderMetrics();
      renderClips();
      renderCalibration();
      renderComparison();
      updateSignPanel();
      setStatus('就绪', 1);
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

/** Synchronous: candidate switch -> complete comparison chart. Returns ms. */
function renderComparison() {
  const t0 = performance.now();
  const s = state.session;
  if (!s || !state.view) return 0;
  const view = state.view;
  const micro = s.manifest.impact;
  for (const range of s.manifest.ranges) {
    const canvas = els[`cmp-${range.id}`];
    const width = Math.max(400, Math.round(canvas.clientWidth));
    drawCompareLane(canvas, {
      range,
      columns: s.bucketColumns(range.id, view.first, view.last, width),
      view,
      clippedRuns: s.clippedSegments(range.id, view.first, view.last),
      microWindow: { first: micro.microFirst, last: micro.microLast },
      candidate: state.candidate === range.id,
      sampleRate: s.manifest.sampleRate,
    });
  }
  for (const range of s.manifest.ranges) {
    const radio = els[`cand-${range.id}`];
    if (radio) radio.checked = state.candidate === range.id;
  }
  const chosen = s.manifest.ranges.find((r) => r.id === state.candidate);
  els['sign-range'].textContent = chosen ? chosen.label : '—';
  els['view-caption'].textContent = `#${fmtInteger(view.first)} … #${fmtInteger(view.last)} · ${fmtCount(view.last - view.first)} 点`;
  return performance.now() - t0;
}

function switchCandidate(rangeId) {
  if (!state.session || !state.session.rangeIds.includes(rangeId)) return 0;
  if (state.signed) return 0; // the signed choice is final
  state.candidate = rangeId;
  return renderComparison();
}

function renderMetrics() {
  const cmp = state.comparison;
  const tbody = els['range-metrics'].querySelector('tbody');
  tbody.innerHTML = '';
  for (const range of state.session.manifest.ranges) {
    const r = cmp.ranges[range.id];
    const sat = r.saturation;
    const micro = r.micro;
    const tr = document.createElement('tr');
    tr.dataset.range = range.id;
    const cells = [
      range.label,
      sat.satSamples ? `${fmtDuration(sat.satNs)}（${fmtCount(sat.satSamples)} 点）` : '无削顶',
      String(sat.segmentCount),
      sat.longest ? `${fmtDuration(sat.longest.durationNs)} · ${fmtCount(sat.longest.count)} 点` : '—',
      `${(micro.tickG * 1e6).toFixed(2)} µg/刻度`,
      `${fmtCount(micro.p2pTicks)} 刻度 ≈ ${(micro.p2pG * 1e6).toFixed(1)} µg`,
    ];
    for (const text of cells) {
      const td = document.createElement('td');
      td.textContent = text;
      tr.append(td);
    }
    const td = document.createElement('td');
    td.textContent = micro.discernible ? '可辨' : '不可辨';
    td.className = micro.discernible ? 'ok' : 'bad';
    tr.append(td);
    tbody.append(tr);
  }
  const rec = cmp.recommendation;
  const badge = els['rec-badge'];
  if (rec.verdict === 'ok') {
    const chosen = state.session.manifest.ranges.find((x) => x.id === rec.rangeId);
    badge.className = 'badge ok';
    badge.textContent = `建议：${chosen.label}`;
  } else {
    badge.className = 'badge bad';
    badge.textContent = '需复测';
  }
  els.recommendation.textContent = rec.reasons.join('；');
}

function renderClips() {
  const tbody = els['clip-table'].querySelector('tbody');
  tbody.innerHTML = '';
  for (const range of state.session.manifest.ranges) {
    const sat = state.comparison.ranges[range.id].saturation;
    for (const seg of sat.segments) {
      const tr = document.createElement('tr');
      tr.dataset.range = range.id;
      for (const text of [
        range.label,
        seg.rail === 'top' ? '上限' : '下限',
        `#${fmtInteger(seg.first)}`,
        `#${fmtInteger(seg.last)}`,
        `${fmtDuration(seg.durationNs)} · ${fmtCount(seg.count)} 点`,
      ]) {
        const td = document.createElement('td');
        td.textContent = text;
        tr.append(td);
      }
      const td = document.createElement('td');
      const btn = document.createElement('button');
      btn.textContent = '回看原始片段';
      btn.addEventListener('click', () => reviewSegment(range.id, seg.first, seg.last));
      td.append(btn);
      tr.append(td);
      tbody.append(tr);
    }
  }
  if (!tbody.children.length) {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = 6;
    td.textContent = '冲击窗口内无削顶时段';
    tr.append(td);
    tbody.append(tr);
  }
}

function renderCalibration() {
  const cal = state.session.verifyCalibrations();
  const tbody = els['cal-table'].querySelector('tbody');
  tbody.innerHTML = '';
  const labels = Object.fromEntries(state.session.manifest.ranges.map((r) => [r.id, r.label]));
  for (const record of cal.records) {
    for (const check of record.checks) {
      const tr = document.createElement('tr');
      for (const text of [
        record.id,
        labels[check.range],
        check.referenceG.toPrecision(6),
        fmtInteger(check.recordedTicks),
        check.errorTicks.toFixed(3),
      ]) {
        const td = document.createElement('td');
        td.textContent = text;
        tr.append(td);
      }
      const td = document.createElement('td');
      td.textContent = check.pass ? '合格' : '超差';
      td.className = check.pass ? 'ok' : 'bad';
      tr.append(td);
      tbody.append(tr);
    }
  }
  const badge = els['cal-verdict'];
  badge.className = cal.pass ? 'badge ok' : 'badge bad';
  badge.textContent = cal.pass
    ? `全部合格 · 最大误差 ${cal.maxErrorTicks.toFixed(3)} 刻度（< 1）`
    : '存在超差项，禁止签发';
}

async function reviewSegment(rangeId, first, last) {
  const s = state.session;
  if (!s) return null;
  const pad = Math.max(60, Math.round((last - first) * 0.4));
  const wFirst = Math.max(0, first - pad);
  const wLast = Math.min(s.manifest.samplesPerRange, last + pad, wFirst + DETAIL_MAX_SAMPLES);
  const view = { first: wFirst, last: wLast };
  const samples = {};
  for (const r of s.manifest.ranges) samples[r.id] = await s.readSamples(r.id, wFirst, wLast);
  state.detail = { first: wFirst, view, samples };
  for (const r of s.manifest.ranges) {
    drawSegmentDetail(els[`seg-${r.id}`], {
      range: r,
      samples: samples[r.id],
      first: wFirst,
      view,
      clippedRuns: s.clippedSegments(r.id, wFirst, wLast),
      sampleRate: s.manifest.sampleRate,
    });
  }
  els['seg-caption'].textContent = `#${fmtInteger(wFirst)} … #${fmtInteger(wLast)} · ${fmtCount(wLast - wFirst)} 点/档`;
  return state.detail;
}

function updateSignPanel() {
  const cal = state.session?.verifyCalibrations();
  const canSign = !!state.session && !state.signed && !!state.candidate && cal?.pass;
  els['btn-sign'].disabled = !canSign;
  els['btn-retrieve'].disabled = !state.signed;
  // the signed choice is final; freeze the trial toggle
  els['cand-high'].disabled = !state.session || !!state.signed;
  els['cand-low'].disabled = !state.session || !!state.signed;
  const badge = els['sign-state'];
  if (state.signed) {
    badge.className = 'badge ok';
    badge.textContent = '已签发';
  } else {
    badge.className = 'badge idle';
    badge.textContent = cal && !cal.pass ? '校准未通过' : '未签发';
  }
}

async function doSign(verifier) {
  if (!state.session || state.signed) return state.signed;
  const name = String(verifier ?? els.verifier.value).trim();
  els['btn-sign'].disabled = true;
  try {
    const rec = await state.session.sign(state.candidate, name);
    state.signed = rec;
    els['sign-result'].textContent =
      `签发记录：${rec.impactId} · ${rec.chosenLabel} · 检定员 ${rec.verifier} · ${rec.signedAt}\n` +
      `原始记录 SHA-256：${rec.recordSha256}\n` +
      `校准核对：${rec.calibration.records} 组记录 ${rec.calibration.checks} 项，最大误差 ${rec.calibration.maxErrorTicks.toFixed(3)} 刻度 · ` +
      `${rec.followedRecommendation ? '遵循建议档位' : '未遵循建议档位（人工判定）'}`;
    updateSignPanel();
    return rec;
  } catch (err) {
    els['sign-result'].textContent = `签发失败：${err.message}`;
    updateSignPanel();
    throw err;
  }
}

async function doRetrieve({ download = true } = {}) {
  if (!state.session || !state.signed) return null;
  els['btn-retrieve'].disabled = true;
  try {
    const r = await state.session.retrieve();
    if (download) {
      const blob = new Blob([r.bytes], { type: 'application/octet-stream' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `${state.signed.impactId}-${r.range}.bin`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    }
    els['retrieve-result'].textContent =
      `已领回 ${state.signed.chosenLabel} 原始记录：${fmtCount(r.samples)} 点（${(r.bytes.byteLength / 1048576).toFixed(1)} MiB）· SHA-256 校验一致`;
    return { range: r.range, samples: r.samples, sha256: r.sha256, byteLength: r.bytes.byteLength };
  } finally {
    els['btn-retrieve'].disabled = !state.signed;
  }
}

/* ---- view controls & drag-to-zoom on the comparison lanes ---- */

function setView(first, last) {
  const s = state.session;
  if (!s) return 0;
  const total = s.manifest.samplesPerRange;
  const a = Math.max(0, Math.min(Math.round(Math.min(first, last)), total));
  const b = Math.max(0, Math.min(Math.round(Math.max(first, last)), total));
  if (b - a < 200) return 0;
  state.view = { first: a, last: b };
  return renderComparison();
}

function attachLaneDrag(canvas) {
  let startFrac = null;
  let lastFrac = null;
  const fracOf = (clientX) => {
    const rect = canvas.getBoundingClientRect();
    return Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
  };
  canvas.addEventListener('pointerdown', (e) => {
    if (!state.session) return;
    canvas.setPointerCapture(e.pointerId);
    startFrac = lastFrac = fracOf(e.clientX);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (startFrac == null) return;
    lastFrac = fracOf(e.clientX);
  });
  canvas.addEventListener('pointerup', () => {
    if (startFrac == null) return;
    const a = Math.min(startFrac, lastFrac);
    const b = Math.max(startFrac, lastFrac);
    startFrac = null;
    lastFrac = null;
    if (b - a <= 0.002) return;
    const v = state.view;
    setView(v.first + a * (v.last - v.first), v.first + b * (v.last - v.first));
  });
  canvas.addEventListener('pointercancel', () => { startFrac = null; lastFrac = null; });
}

attachLaneDrag(els['cmp-high']);
attachLaneDrag(els['cmp-low']);

els['btn-load'].addEventListener('click', () => loadRecord());
els['btn-reload'].addEventListener('click', () => loadRecord());
els['btn-view-impact'].addEventListener('click', () => {
  const imp = state.session.manifest.impact;
  setView(imp.windowFirst, imp.windowLast);
});
els['btn-view-all'].addEventListener('click', () => setView(0, state.session.manifest.samplesPerRange));
els['cand-high'].addEventListener('change', () => switchCandidate('high'));
els['cand-low'].addEventListener('change', () => switchCandidate('low'));
els['btn-sign'].addEventListener('click', () => doSign().catch(() => {}));
els['btn-retrieve'].addEventListener('click', () => doRetrieve().catch((err) => {
  els['retrieve-result'].textContent = `领回失败：${err.message}`;
}));

/* ---- test / automation API ---- */

globalThis.__IMPACT = {
  load: loadRecord,
  get ready() { return !!state.session; },
  get state() { return state; },
  get session() { return state.session; },
  compare: () => state.comparison,
  switchCandidate,
  setView,
  reviewSegment,
  verify: () => state.session.verifyCalibrations(),
  sign: (verifier) => doSign(verifier),
  retrieve: () => doRetrieve({ download: false }),
  benchSwitch(n = 60) {
    const ids = state.session.rangeIds;
    const times = [];
    for (let i = 0; i < n; i++) {
      const t0 = performance.now();
      switchCandidate(ids[i % ids.length]);
      times.push(performance.now() - t0);
    }
    times.sort((a, b) => a - b);
    const pick = (p) => times[Math.min(times.length - 1, Math.ceil(p * times.length) - 1)];
    return { n, p50: pick(0.5), p95: pick(0.95), max: times[times.length - 1] };
  },
};

if (autoLoad) loadRecord().catch(() => {});
