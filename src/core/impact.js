// Impact-test range trial-selection and sign-off. Pure core: no DOM, no I/O
// beyond the injected sources. Two ranges (high/low) of the same impact are
// streamed once each into their own run/bucket indices; the raw records are
// never held resident — only bounded indices, and the signed record's hash.
import { nsFor } from './measure.js';
import { RangeSource, memorySource } from './source.js';
import { RunIndex, CHUNK_SAMPLES } from './runs.js';
import { BucketIndex } from './heatmap.js';
import { Sha256 } from './sha256.js';

export class ImpactManifestError extends Error {
  constructor(message, field) {
    super(message);
    this.name = 'ImpactManifestError';
    this.field = field;
  }
}

export const DETAIL_MAX_SAMPLES = 262144;
const LOAD_CHUNK = CHUNK_SAMPLES * 8192; // 1,048,576 samples (4 MB) per read
const SAFE_FILE = /^[a-zA-Z0-9._-]+$/;

/** A range is discernible when the micro-vibration spans at least this many ticks. */
export const DISCERNIBLE_TICKS = 2;

export function validateImpactManifest(m) {
  if (!m || typeof m !== 'object') throw new ImpactManifestError('manifest is not an object');
  if (m.format !== 'int32le') throw new ImpactManifestError(`unsupported format ${JSON.stringify(m.format)}`, 'format');
  if (typeof m.impactId !== 'string' || !m.impactId) throw new ImpactManifestError('impactId is required', 'impactId');
  if (!Number.isFinite(m.sampleRate) || m.sampleRate <= 0) throw new ImpactManifestError('sampleRate must be > 0', 'sampleRate');
  if (!Number.isInteger(m.samplesPerRange) || m.samplesPerRange <= 0) {
    throw new ImpactManifestError('samplesPerRange must be a positive integer', 'samplesPerRange');
  }
  if (!Array.isArray(m.ranges) || m.ranges.length !== 2) {
    throw new ImpactManifestError('exactly two ranges (high/low) are required', 'ranges');
  }
  const ids = new Set();
  const files = new Set();
  for (const [i, r] of m.ranges.entries()) {
    if (!r || typeof r.id !== 'string' || !r.id) throw new ImpactManifestError(`range ${i} has no id`, 'ranges');
    if (ids.has(r.id)) throw new ImpactManifestError(`duplicate range id ${r.id}`, 'ranges');
    ids.add(r.id);
    if (typeof r.file !== 'string' || !SAFE_FILE.test(r.file) || r.file === '.' || r.file === '..') {
      throw new ImpactManifestError(`range ${r.id} has an unsafe file name`, 'ranges');
    }
    if (files.has(r.file)) throw new ImpactManifestError(`duplicate range file ${r.file}`, 'ranges');
    files.add(r.file);
    if (!Number.isInteger(r.fullScale) || r.fullScale <= 0) throw new ImpactManifestError(`range ${r.id} fullScale must be a positive integer`, 'ranges');
    if (!Number.isInteger(r.minValue) || r.minValue >= 0) throw new ImpactManifestError(`range ${r.id} minValue must be a negative integer`, 'ranges');
    if (!Number.isFinite(r.fullScaleG) || r.fullScaleG <= 0) throw new ImpactManifestError(`range ${r.id} fullScaleG must be > 0`, 'ranges');
  }
  const imp = m.impact;
  if (!imp || typeof imp !== 'object') throw new ImpactManifestError('impact window is required', 'impact');
  for (const key of ['windowFirst', 'windowLast', 'microFirst', 'microLast']) {
    if (!Number.isInteger(imp[key]) || imp[key] < 0 || imp[key] > m.samplesPerRange) {
      throw new ImpactManifestError(`impact.${key} must be a sample index inside the record`, 'impact');
    }
  }
  if (imp.windowLast <= imp.windowFirst) throw new ImpactManifestError('impact window is empty', 'impact');
  if (imp.microLast <= imp.microFirst) throw new ImpactManifestError('micro-vibration window is empty', 'impact');
  if (imp.microFirst < imp.windowFirst || imp.microLast > imp.windowLast) {
    throw new ImpactManifestError('micro-vibration window must lie inside the impact window', 'impact');
  }
  if (!Array.isArray(m.calibrations) || m.calibrations.length === 0) {
    throw new ImpactManifestError('calibrations must be a non-empty array', 'calibrations');
  }
  for (const [i, cal] of m.calibrations.entries()) {
    if (!cal || typeof cal.id !== 'string' || !cal.id) throw new ImpactManifestError(`calibration ${i} has no id`, 'calibrations');
    if (!Array.isArray(cal.points) || cal.points.length === 0) throw new ImpactManifestError(`calibration ${cal.id} has no points`, 'calibrations');
    const covered = new Set();
    for (const p of cal.points) {
      if (!p || !ids.has(p.range)) throw new ImpactManifestError(`calibration ${cal.id} references an unknown range`, 'calibrations');
      if (!Number.isFinite(p.referenceG)) throw new ImpactManifestError(`calibration ${cal.id} has a bad referenceG`, 'calibrations');
      if (!Number.isInteger(p.recordedTicks)) throw new ImpactManifestError(`calibration ${cal.id} recordedTicks must be an integer`, 'calibrations');
      covered.add(p.range);
    }
    for (const id of ids) {
      if (!covered.has(id)) throw new ImpactManifestError(`calibration ${cal.id} does not cover range ${id}`, 'calibrations');
    }
  }
  return normalizeImpactManifest(m);
}

function normalizeImpactManifest(m) {
  return {
    version: m.version ?? 1,
    format: 'int32le',
    impactId: m.impactId,
    sampleRate: m.sampleRate,
    samplePeriodNs: Math.round(1e9 / m.sampleRate),
    samplesPerRange: m.samplesPerRange,
    impact: {
      windowFirst: m.impact.windowFirst,
      windowLast: m.impact.windowLast,
      microFirst: m.impact.microFirst,
      microLast: m.impact.microLast,
    },
    ranges: m.ranges.map((r) => ({
      id: r.id,
      label: r.label ?? r.id,
      file: r.file,
      fullScale: r.fullScale,
      minValue: r.minValue,
      fullScaleG: r.fullScaleG,
      // 最小可辨微振: one tick of this range, in g
      tickG: r.fullScaleG / r.fullScale,
    })),
    calibrations: m.calibrations.map((c) => ({
      id: c.id,
      label: c.label ?? c.id,
      points: c.points.map((p) => ({ range: p.range, referenceG: p.referenceG, recordedTicks: p.recordedTicks })),
    })),
  };
}

/** Single-band manifest view of one range, so the existing indices apply unchanged. */
export function rangeManifest(impact, range) {
  return {
    format: 'int32le',
    totalSamples: impact.samplesPerRange,
    sampleRate: impact.sampleRate,
    samplePeriodNs: impact.samplePeriodNs,
    fullScale: range.fullScale,
    minValue: range.minValue,
    railSpan: range.fullScale - range.minValue,
    bands: [{ id: range.id, label: range.label, file: range.file, first: 0, last: impact.samplesPerRange, length: impact.samplesPerRange }],
    examples: [],
  };
}

/**
 * Cross-check both ranges against the independent calibration records.
 * Every check must land below one tick of error: |recorded - reference| < 1 tick.
 */
export function verifyCalibrations(manifest) {
  const tickOf = new Map(manifest.ranges.map((r) => [r.id, r.tickG]));
  const records = manifest.calibrations.map((cal) => {
    const checks = cal.points.map((p) => {
      const tickG = tickOf.get(p.range);
      const referenceTicks = p.referenceG / tickG;
      const errorTicks = Math.abs(p.recordedTicks - referenceTicks);
      return { range: p.range, referenceG: p.referenceG, recordedTicks: p.recordedTicks, errorTicks, pass: errorTicks < 1 };
    });
    return { id: cal.id, label: cal.label, checks, pass: checks.every((c) => c.pass) };
  });
  const all = records.flatMap((r) => r.checks);
  const maxErrorTicks = all.reduce((mx, c) => Math.max(mx, c.errorTicks), 0);
  return {
    records,
    recordCount: records.length,
    rangeCount: manifest.ranges.length,
    checkCount: all.length,
    maxErrorTicks,
    pass: records.every((r) => r.pass),
  };
}

export class ImpactSession {
  #sources;
  #runs;
  #buckets;

  constructor(manifest, sources, runs, buckets) {
    this.manifest = manifest;
    this.#sources = sources;
    this.#runs = runs;
    this.#buckets = buckets;
    this.signed = null;
    this.destroyed = false;
  }

  static async load({ manifestData, manifestUrl, baseDir = '', sources, memoryArrays, onProgress } = {}) {
    let raw = manifestData;
    if (!raw) {
      const url = manifestUrl ?? `${baseDir}manifest.json`;
      const res = await fetch(url);
      if (!res.ok) throw new Error(`impact manifest fetch failed: HTTP ${res.status}`);
      raw = await res.json();
    }
    const manifest = validateImpactManifest(raw);
    const srcs = {};
    const runs = {};
    const buckets = {};
    for (const range of manifest.ranges) {
      const rm = rangeManifest(manifest, range);
      srcs[range.id] = sources?.[range.id]
        ?? (memoryArrays?.[range.id] ? memorySource(rm, memoryArrays[range.id]) : new RangeSource(rm, baseDir));
      runs[range.id] = new RunIndex(rm);
      buckets[range.id] = new BucketIndex(rm);
    }
    // one streaming pass per range feeds both of its indices; nothing is retained
    const totalWork = manifest.samplesPerRange * manifest.ranges.length;
    let processed = 0;
    for (const range of manifest.ranges) {
      const rm = rangeManifest(manifest, range);
      await srcs[range.id].scan(0, rm.totalSamples, LOAD_CHUNK, (globalStart, view) => {
        runs[range.id].ingest(globalStart, view);
        buckets[range.id].ingest(globalStart, view);
        processed += view.length;
        onProgress?.(processed / totalWork, range.id);
      });
      runs[range.id].finish();
      buckets[range.id].finish();
    }
    onProgress?.(1, 'done');
    return new ImpactSession(manifest, srcs, runs, buckets);
  }

  get rangeIds() { return this.manifest.ranges.map((r) => r.id); }

  range(id) {
    const r = this.manifest.ranges.find((x) => x.id === id);
    if (!r) throw new ImpactManifestError(`unknown range ${id}`, 'ranges');
    return r;
  }

  #guard() {
    if (this.destroyed) throw new Error('session destroyed');
  }

  /** Saturated (clipped) segments of one range inside [first, last), with durations. */
  clippedSegments(rangeId, first, last) {
    this.#guard();
    const runs = this.#runs[rangeId].runsIn(first, last);
    return runs.map((r) => ({
      range: rangeId,
      rail: r.rail,
      first: r.first,
      last: r.last,
      count: r.last - r.first,
      durationNs: nsFor(r.last - r.first, this.manifest),
    }));
  }

  /** Per-range saturation summary over the window. */
  saturationSummary(rangeId, first, last) {
    const segments = this.clippedSegments(rangeId, first, last);
    const satSamples = segments.reduce((n, s) => n + s.count, 0);
    const longest = segments.reduce((best, s) => (!best || s.count > best.count ? s : best), null);
    return { range: rangeId, segments, segmentCount: segments.length, satSamples, satNs: nsFor(satSamples, this.manifest), longest };
  }

  /**
   * Micro-vibration read over the manifest's micro window: the exact peak-to-peak
   * span at bucket resolution, in ticks and in g, plus whether this range can
   * discern it (span covers at least DISCERNIBLE_TICKS ticks).
   */
  microVibration(rangeId) {
    this.#guard();
    const range = this.range(rangeId);
    const { microFirst, microLast } = this.manifest.impact;
    const b = this.#buckets[rangeId];
    const max = b.rangeMax(microFirst, microLast);
    const min = b.rangeMin(microFirst, microLast);
    const p2pTicks = max == null || min == null ? 0 : max - min;
    return {
      range: rangeId,
      tickG: range.tickG,
      p2pTicks,
      p2pG: p2pTicks * range.tickG,
      discernible: p2pTicks >= DISCERNIBLE_TICKS,
    };
  }

  /**
   * Full comparison of both ranges over the impact window: clipped durations,
   * minimum discernible micro-vibration (one tick) and the recommendation.
   */
  compare() {
    this.#guard();
    const { windowFirst, windowLast } = this.manifest.impact;
    const ranges = {};
    for (const r of this.manifest.ranges) {
      ranges[r.id] = {
        range: r,
        saturation: this.saturationSummary(r.id, windowFirst, windowLast),
        micro: this.microVibration(r.id),
      };
    }
    return { window: { first: windowFirst, last: windowLast }, ranges, recommendation: recommend(this.manifest, ranges) };
  }

  verifyCalibrations() {
    return verifyCalibrations(this.manifest);
  }

  bucketColumns(rangeId, first, last, columns) {
    this.#guard();
    return this.#buckets[rangeId].columns(first, last, columns);
  }

  /** Raw samples of one range over [first, last), bounded to DETAIL_MAX_SAMPLES. */
  async readSamples(rangeId, first, last) {
    this.#guard();
    if (last <= first) return new Int32Array(0);
    if (last - first > DETAIL_MAX_SAMPLES) throw new RangeError(`detail window too large (${last - first})`);
    const out = new Int32Array(last - first);
    await this.#sources[rangeId].scan(first, last, CHUNK_SAMPLES, (globalStart, view) => {
      out.set(view, globalStart - first);
    });
    return out;
  }

  /**
   * Sign the trial selection. Requires the calibration cross-check to pass.
   * The signed record binds the choice to the SHA-256 of the chosen range's
   * original record, computed by streaming — the record is never held whole.
   */
  async sign(rangeId, verifier) {
    this.#guard();
    if (this.signed) throw new Error('already signed');
    const range = this.range(rangeId);
    if (typeof verifier !== 'string' || !verifier.trim()) throw new TypeError('verifier is required');
    const calibration = this.verifyCalibrations();
    if (!calibration.pass) throw new Error('calibration check failed; signing is blocked');
    const cmp = this.compare();
    const rec = cmp.recommendation;
    const recordSha256 = await this.#hashRange(rangeId);
    const sat = {};
    for (const id of this.rangeIds) sat[id] = { satSamples: cmp.ranges[id].saturation.satSamples, segments: cmp.ranges[id].saturation.segmentCount };
    this.signed = Object.freeze({
      impactId: this.manifest.impactId,
      chosenRange: range.id,
      chosenLabel: range.label,
      verifier: verifier.trim(),
      signedAt: new Date().toISOString(),
      recordSha256,
      recordSamples: this.manifest.samplesPerRange,
      calibration: Object.freeze({ records: calibration.recordCount, checks: calibration.checkCount, maxErrorTicks: calibration.maxErrorTicks }),
      saturation: Object.freeze(sat),
      followedRecommendation: rec.rangeId === range.id,
    });
    return this.signed;
  }

  /**
   * Hand back the original record of the signed range. The bytes are streamed,
   * re-hashed and checked against the signed digest before they are released.
   */
  async retrieve() {
    this.#guard();
    if (!this.signed) throw new Error('not signed yet');
    const rangeId = this.signed.chosenRange;
    const total = this.manifest.samplesPerRange;
    const out = new Int32Array(total);
    const sha = new Sha256();
    await this.#sources[rangeId].scan(0, total, LOAD_CHUNK, (globalStart, view) => {
      out.set(view, globalStart);
      sha.update(new Uint8Array(view.buffer, view.byteOffset, view.byteLength));
    });
    const hex = sha.digestHex();
    if (hex !== this.signed.recordSha256) {
      throw new Error(`retrieved record does not match the signed digest (${hex} != ${this.signed.recordSha256})`);
    }
    return { range: rangeId, samples: total, bytes: out.buffer, sha256: hex };
  }

  async #hashRange(rangeId) {
    const sha = new Sha256();
    await this.#sources[rangeId].scan(0, this.manifest.samplesPerRange, LOAD_CHUNK, (globalStart, view) => {
      sha.update(new Uint8Array(view.buffer, view.byteOffset, view.byteLength));
    });
    return sha.digestHex();
  }

  destroy() {
    this.destroyed = true;
    this.#sources = null;
    this.#runs = null;
    this.#buckets = null;
  }
}

/**
 * Pick the range from saturation duration and minimum discernible vibration:
 * a clipped range corrupts the peak, so prefer the clean one — provided it can
 * still discern the micro-vibration. Both clean -> the finer tick wins.
 */
export function recommend(manifest, ranges) {
  const [a, b] = manifest.ranges.map((r) => ranges[r.id]);
  const finer = a.range.tickG <= b.range.tickG ? a : b;
  const coarser = finer === a ? b : a;
  const reasons = [];
  const fmt = (x) => x.toLocaleString('zh-CN');
  if (a.saturation.satSamples === 0 && b.saturation.satSamples === 0) {
    reasons.push(`两档在冲击窗口内均无削顶；${finer.range.label} 最小可辨微振更细（${(finer.range.tickG * 1e6).toFixed(2)} µg/刻度）`);
    return { rangeId: finer.range.id, verdict: 'ok', reasons };
  }
  if (finer.saturation.satSamples > 0 && coarser.saturation.satSamples === 0) {
    reasons.push(`${finer.range.label} 削顶 ${fmt(finer.saturation.satSamples)} 点（${finer.saturation.segmentCount} 段），不能用于峰值计量`);
    if (coarser.micro.discernible) {
      reasons.push(`${coarser.range.label} 无削顶，且实测微振峰峰 ${fmt(coarser.micro.p2pTicks)} 刻度 ≥ ${DISCERNIBLE_TICKS}，可辨`);
      return { rangeId: coarser.range.id, verdict: 'ok', reasons };
    }
    reasons.push(`${coarser.range.label} 最小可辨微振过粗，实测微振仅 ${fmt(coarser.micro.p2pTicks)} 刻度，两档均不可用`);
    return { rangeId: null, verdict: 'retest', reasons };
  }
  if (coarser.saturation.satSamples > 0 && finer.saturation.satSamples === 0) {
    reasons.push(`${coarser.range.label} 削顶 ${fmt(coarser.saturation.satSamples)} 点；${finer.range.label} 无削顶且分辨力更高`);
    return { rangeId: finer.range.id, verdict: 'ok', reasons };
  }
  reasons.push('两档均出现削顶，本次冲击超出两档量程，需复测');
  return { rangeId: null, verdict: 'retest', reasons };
}
