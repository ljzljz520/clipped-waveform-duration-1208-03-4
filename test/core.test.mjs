// Node-level tests for the pure core, run against the real 30M-sample data
// through an in-memory source plus synthetic edge cases.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateManifest, ManifestError, bandAt } from '../src/core/manifest.js';
import { normalizeSelection, nsFor } from '../src/core/measure.js';
import { memorySource } from '../src/core/source.js';
import { RunIndex } from '../src/core/runs.js';
import { BucketIndex } from '../src/core/heatmap.js';
import { Session } from '../src/core/session.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = path.join(root, 'data');

const manifestRaw = JSON.parse(fs.readFileSync(path.join(dataDir, 'manifest.json'), 'utf8'));
const truth = JSON.parse(fs.readFileSync(path.join(dataDir, 'truth.json'), 'utf8'));
const manifest = validateManifest(manifestRaw);

// load the three bands into one contiguous Int32Array for the in-memory source
const all = new Int32Array(manifest.totalSamples);
{
  let at = 0;
  for (const b of manifest.bands) {
    const buf = fs.readFileSync(path.join(dataDir, b.file));
    const arr = new Int32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
    all.set(arr, at);
    at += arr.length;
  }
}
const source = memorySource(manifest, all);

const runs = new RunIndex(manifest);
await runs.build(source);
const buckets = new BucketIndex(manifest);
await buckets.build(source);
const session = new Session(manifest, source, runs, buckets);

/* ---- manifest ---- */

test('manifest: validates the generated manifest', () => {
  assert.equal(manifest.totalSamples, 30000000);
  assert.equal(manifest.bands.length, 3);
  assert.equal(manifest.bands.at(-1).last, manifest.totalSamples);
  assert.equal(bandAt(manifest, 11999999), 0);
  assert.equal(bandAt(manifest, 12000000), 1);
  assert.equal(bandAt(manifest, 0), 0);
  assert.equal(bandAt(manifest, 29999999), 2);
  assert.equal(bandAt(manifest, 30000000), -1);
});

test('manifest: rejects gaps, overlaps, bad format, unsafe files', () => {
  const base = structuredClone(manifestRaw);
  base.bands[1].first = 12000001;
  assert.throws(() => validateManifest(base), ManifestError);
  const base2 = structuredClone(manifestRaw);
  base2.bands[2].file = '../escape';
  assert.throws(() => validateManifest(base2), ManifestError);
  const base3 = structuredClone(manifestRaw);
  base3.format = 'int16le';
  assert.throws(() => validateManifest(base3), ManifestError);
  const base4 = structuredClone(manifestRaw);
  base4.bands.pop();
  assert.throws(() => validateManifest(base4), ManifestError);
});

/* ---- index truth ---- */

test('runs: finds exactly the planted saturated runs', () => {
  // every truth run is one index entry; allow the same start/end match
  const expected = truth.saturatedRuns.filter((r) => r.saturated).map((r) => [r.first, r.last]);
  for (const [first, last] of expected) {
    const q = runs.query(manifest, first, first + 1);
    assert.ok(q, `no run at ${first}`);
    assert.equal(q.plateauFirst, first, `run start at ${first}`);
    assert.equal(q.plateauLast, last, `run end at ${first}`);
  }
});

test('runs: one-tick-below control is not on the rail', () => {
  const q = runs.query(manifest, 7000000, 7000001);
  assert.equal(q, null, 'sample at fullScale-1 must not be saturated');
});

test('runs: isolated and two-point contacts are runs too', () => {
  const q0 = runs.query(manifest, 5000000, 5000001);
  assert.ok(q0, 'isolated contact missed');
  assert.equal(q0.plateauFirst, 5000000);
  assert.equal(q0.plateauLast, 5000001);
  // 9000000 and 9000001 are adjacent, so they form a single 2-point run
  const q1 = runs.query(manifest, 9000000, 9000002);
  assert.ok(q1, 'two-point contact missed');
  assert.equal(q1.plateauFirst, 9000000);
  assert.equal(q1.plateauLast, 9000002);
  assert.equal(q1.flatTogether, 2);
});

/* ---- in-box intersection ---- */

test('selection: clamping keeps the original selection but measures in box', () => {
  const out = normalizeSelection(manifest, -5, 30000005);
  assert.equal(out.first, 0);
  assert.equal(out.last, 30000000);
  const empty = normalizeSelection(manifest, 10, 10);
  assert.equal(empty.empty, true);
  const swapped = normalizeSelection(manifest, 500, 100);
  assert.equal(swapped.first, 100);
  assert.equal(swapped.last, 500);
  assert.throws(() => normalizeSelection(manifest, NaN, 10), RangeError);
});

test('measure: whole plateau selection reports full length', () => {
  const m = session.measureRange(5996000, 6012000);
  assert.equal(m.saturated, true);
  assert.equal(m.rail, 'top');
  assert.equal(m.value, manifest.fullScale);
  assert.equal(m.plateauFirst, 6000000);
  assert.equal(m.plateauLast, 6008000);
  assert.equal(m.flatTogether, 8000);
  assert.equal(m.spanNs, nsFor(8000, manifest));
});

test('measure: left clip counts only the in-box intersection', () => {
  // box ends 3000 samples into the plateau
  const m = session.measureRange(5980000, 6003000);
  assert.equal(m.saturated, true);
  assert.equal(m.plateauFirst, 6000000);
  assert.equal(m.flatTogether, 3000);
  assert.equal(m.spanNs, nsFor(3000, manifest));
  assert.equal(m.count, 23000);
});

test('measure: right clip counts only the in-box intersection', () => {
  const m = session.measureRange(6005000, 6020000);
  assert.equal(m.saturated, true);
  assert.equal(m.plateauFirst, 6000000);
  assert.equal(m.flatTogether, 3000);
  assert.equal(m.spanNs, nsFor(3000, manifest));
});

test('measure: middle clip covers the entire plateau', () => {
  const m = session.measureRange(5999000, 6009000);
  assert.equal(m.flatTogether, 8000);
  assert.equal(m.spanNs, nsFor(8000, manifest));
  assert.equal(m.plateauFirst, 6000000);
  assert.equal(m.plateauLast, 6008000);
});

test('measure: control one tick below is non-saturated with same shape', () => {
  const m = session.measureRange(6996000, 7012000);
  assert.equal(m.saturated, false);
  assert.equal(m.value, null);
  assert.equal(m.count, 16000);
  assert.equal(m.spanNs, 0);
});

test('measure: cross-band plateau intersects both bands', () => {
  const m = session.measureRange(11990000, 12010000);
  assert.equal(m.saturated, true);
  assert.equal(m.plateauFirst, 11996000);
  assert.equal(m.plateauLast, 12004000);
  assert.equal(m.flatTogether, 8000);
  assert.equal(m.bands.length, 2);
  assert.deepEqual(m.bands.map((b) => b.id), ['A', 'B']);
  assert.equal(m.bands[0].overlapLast, 12000000);
  assert.equal(m.bands[1].overlapFirst, 12000000);
});

test('measure: plateau clipped by record end', () => {
  const m = session.measureRange(29990000, 30000000);
  assert.equal(m.saturated, true);
  assert.equal(m.plateauLast, 30000000);
  assert.equal(m.flatTogether, 5000);
  assert.equal(m.spanNs, nsFor(5000, manifest));
});

test('measure: negative rail plateau is saturated from below', () => {
  const m = session.measureRange(2998000, 3006000);
  assert.equal(m.saturated, true);
  assert.equal(m.rail, 'bottom');
  assert.equal(m.value, manifest.minValue);
  assert.equal(m.flatTogether, 4000);
});

test('measure: no rail sample yields no saturation', () => {
  const m = session.measureRange(1000000, 1004000);
  assert.equal(m.saturated, false);
});

test('measure: result is deterministic across 1000 repeat reads', () => {
  let first;
  for (let i = 0; i < 1000; i++) {
    const m = session.measureRange(5980000, 6003000);
    const s = JSON.stringify(m);
    if (first === undefined) first = s;
    else assert.equal(s, first);
  }
});

/* ---- bucket index ---- */

test('buckets: saturation flag agrees with the run index on every plateau', () => {
  for (const r of truth.saturatedRuns) {
    if (!r.saturated) continue;
    const cols = buckets.columns(r.first, r.last, 8);
    let any = 0;
    for (let i = 0; i < cols.sat.length; i++) any |= cols.sat[i];
    assert.ok(any !== 0, `no saturated column over run at ${r.first}`);
  }
});

test('buckets: control band region reports no saturation in its own interval', () => {
  const cols = buckets.columns(7001000, 7007000, 8);
  for (let i = 0; i < cols.sat.length; i++) assert.equal(cols.sat[i], 0, `unexpected saturation at column ${i}`);
});

test('buckets: rangeMax and columns max agree', () => {
  const first = 5996000;
  const last = 6012000;
  const cols = buckets.columns(first, last, 64);
  let mx = -Infinity;
  for (let i = 0; i < cols.max.length; i++) mx = Math.max(mx, cols.max[i]);
  assert.equal(buckets.rangeMax(first, last), mx);
  assert.equal(buckets.rangeMax(first, last), manifest.fullScale);
});

test('buckets: column ranges map to contiguous global buckets across band seams', () => {
  const n = buckets.bucketCount;
  assert.equal(buckets.bucketOf(0), 0);
  assert.equal(buckets.bucketOf(manifest.totalSamples - 1), n - 1);
  // contiguous: bucket index never decreases as sample index grows
  let prev = -1;
  for (const i of [0, 11999999, 12000000, 12000001, 21999999, 22000000, 29999999]) {
    const b = buckets.bucketOf(i);
    assert.ok(b >= 0);
    assert.ok(b >= prev);
    prev = b;
  }
});
