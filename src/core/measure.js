// Flat-top measurement. Every function here is pure: the selection is
// clamped to the record, the original selected range survives for the
// "return to original band" jump, and durations are computed from the
// in-selection intersection only.
import { bandAt } from './manifest.js';

/** Nanoseconds for an integer sample count, exact via the sample rate. */
export function nsFor(count, manifest) {
  return Math.round((count * 1e9) / manifest.sampleRate);
}

export function normalizeSelection(manifest, rawFirst, rawLast) {
  const total = manifest.totalSamples;
  if (!Number.isFinite(rawFirst) || !Number.isFinite(rawLast)) {
    throw new RangeError('selection endpoints must be finite numbers');
  }
  const first = Math.min(Math.floor(Math.max(0, Math.min(rawFirst, rawLast))), total);
  const last = Math.min(Math.ceil(Math.max(rawFirst, rawLast, 0)), total);
  return Object.freeze({ first, last, empty: last <= first });
}

export function measureSelection(manifest, selection) {
  const { first, last } = selection;
  if (!selection.empty) assertValid(selection, manifest);
  const count = Math.max(0, last - first);
  return {
    first,
    last,
    count,
    totalNs: nsFor(count, manifest),
    totalMs: nsFor(count, manifest) / 1e6,
    bands: bandsCovering(manifest, first, last),
    empty: selection.empty,
  };
}

function assertValid(selection, manifest) {
  if (!Number.isInteger(selection.first) || !Number.isInteger(selection.last)) {
    throw new TypeError('selection endpoints must be integers');
  }
  if (selection.first < 0 || selection.last > manifest.totalSamples || selection.last <= selection.first) {
    throw new RangeError('selection is outside the record');
  }
}

function bandsCovering(manifest, first, last) {
  if (last <= first) return [];
  const out = [];
  let i = bandAt(manifest, first);
  if (i < 0) return out;
  while (i < manifest.bands.length && manifest.bands[i].first < last) {
    const b = manifest.bands[i];
    out.push({
      id: b.id,
      label: b.label,
      file: b.file,
      first: b.first,
      last: b.last,
      overlapFirst: Math.max(first, b.first),
      overlapLast: Math.min(last, b.last),
      overlapCount: Math.min(last, b.last) - Math.max(first, b.first),
    });
    i++;
  }
  return out;
}

/** Rail values in either direction; ticks are symmetric around centre. */
export function railValues(manifest) {
  return [manifest.fullScale, manifest.minValue];
}

/**
 * Combine the range measurement with the best rail run overlapping it.
 * All durations come from integer sample counts:
 *   totalNs   whole box
 *   spanNs    box ∩ plateau  (the "sustained duration")
 *   flatNs    same as spanNs, expressed for the flat report
 *   plateauNs full plateau length, including the part outside the box
 */
export function saturationResult(manifest, selection, run) {
  const base = measureSelection(manifest, selection);
  if (!run) {
    return { ...base, saturated: false, rail: null, value: null, plateauFirst: null, plateauLast: null, flatTogether: 0, spanNs: 0, flatNs: 0, plateauNs: 0 };
  }
  const value = run.rail === 'top' ? manifest.fullScale : manifest.minValue;
  return {
    ...base,
    saturated: true,
    rail: run.rail,
    value,
    plateauFirst: run.plateauFirst,
    plateauLast: run.plateauLast,
    flatTogether: run.flatTogether,
    spanNs: run.spanNs,
    flatNs: run.spanNs,
    plateauNs: nsFor(run.plateauLast - run.plateauFirst, manifest),
  };
}
