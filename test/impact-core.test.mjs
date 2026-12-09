// Node-level tests for the impact range trial core, run against the real
// generated 2 × 12M-sample record through in-memory sources.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { validateImpactManifest, ImpactManifestError, ImpactSession, verifyCalibrations, recommend, rangeManifest, DISCERNIBLE_TICKS } from '../src/core/impact.js';
import { memorySource } from '../src/core/source.js';
import { RunIndex } from '../src/core/runs.js';
import { Sha256, sha256Hex } from '../src/core/sha256.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = path.join(root, 'data-impact');

const manifestRaw = JSON.parse(fs.readFileSync(path.join(dataDir, 'manifest.json'), 'utf8'));
const truth = JSON.parse(fs.readFileSync(path.join(dataDir, 'truth.json'), 'utf8'));
const manifest = validateImpactManifest(manifestRaw);

const arrays = {};
for (const r of manifest.ranges) {
  const buf = fs.readFileSync(path.join(dataDir, r.file));
  arrays[r.id] = new Int32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
}

const session = await ImpactSession.load({ manifestData: manifestRaw, memoryArrays: arrays });

/* ---- sha256 ---- */

test('sha256: matches node:crypto on empty, short, block-edge and large inputs', () => {
  for (const n of [0, 1, 3, 55, 56, 63, 64, 65, 127, 128, 1000, 1 << 20]) {
    const buf = crypto.randomBytes(n);
    const expected = crypto.createHash('sha256').update(buf).digest('hex');
    assert.equal(sha256Hex(new Uint8Array(buf)), expected, `one-shot mismatch at ${n} bytes`);
    // streaming with awkward chunk sizes must give the same digest
    const sha = new Sha256();
    for (const step of [7, 64, 13, 4096]) {
      const s2 = new Sha256();
      for (let off = 0; off < n; off += step) s2.update(buf.subarray(off, Math.min(n, off + step)));
      assert.equal(s2.digestHex(), expected, `streaming mismatch at ${n} bytes step ${step}`);
    }
    sha.update(buf);
    assert.equal(sha.digestHex(), expected);
  }
});

/* ---- manifest ---- */

test('impact manifest: validates the generated manifest', () => {
  assert.equal(manifest.samplesPerRange, 12000000);
  assert.equal(manifest.ranges.length, 2);
  assert.deepEqual(manifest.ranges.map((r) => r.id), ['high', 'low']);
  assert.equal(manifest.calibrations.length, 4);
  // 最小可辨微振: one tick of each range, finer on the low range
  assert.ok(manifest.ranges[1].tickG < manifest.ranges[0].tickG);
  assert.ok(Math.abs(manifest.ranges[0].tickG - 8 / 8388607) < 1e-15);
});

test('impact manifest: rejects bad shapes', () => {
  const base = structuredClone(manifestRaw);
  base.ranges.pop();
  assert.throws(() => validateImpactManifest(base), ImpactManifestError); // needs exactly 2 ranges
  const b2 = structuredClone(manifestRaw);
  b2.ranges[0].file = '../escape';
  assert.throws(() => validateImpactManifest(b2), ImpactManifestError);
  const b3 = structuredClone(manifestRaw);
  b3.calibrations[0].points = b3.calibrations[0].points.filter((p) => p.range !== 'low');
  assert.throws(() => validateImpactManifest(b3), ImpactManifestError); // record must cover both ranges
  const b4 = structuredClone(manifestRaw);
  b4.impact.microFirst = b4.impact.windowFirst - 10;
  assert.throws(() => validateImpactManifest(b4), ImpactManifestError); // micro window outside impact window
  const b5 = structuredClone(manifestRaw);
  b5.calibrations[1].points[0].recordedTicks = 1.5;
  assert.throws(() => validateImpactManifest(b5), ImpactManifestError);
});

/* ---- clipped segments (削顶时段) ---- */

test('clipped segments match truth exactly on both ranges', () => {
  const { windowFirst, windowLast } = manifest.impact;
  for (const rangeId of ['high', 'low']) {
    const segs = session.clippedSegments(rangeId, windowFirst, windowLast);
    const want = truth.ranges[rangeId].clippedRuns;
    assert.equal(segs.length, want.length, `${rangeId} segment count`);
    for (let i = 0; i < want.length; i++) {
      assert.equal(segs[i].first, want[i].first, `${rangeId} run ${i} start`);
      assert.equal(segs[i].last, want[i].last, `${rangeId} run ${i} end`);
      assert.equal(segs[i].rail, want[i].rail);
      assert.equal(segs[i].count, want[i].count);
    }
  }
});

test('saturation summary: low range clips 1074 samples (53.7 ms), high is clean', () => {
  const { windowFirst, windowLast } = manifest.impact;
  const low = session.saturationSummary('low', windowFirst, windowLast);
  assert.equal(low.satSamples, truth.ranges.low.satSamplesInWindow);
  assert.equal(low.satSamples, 1074);
  assert.equal(low.satNs, Math.round((1074 * 1e9) / manifest.sampleRate));
  assert.equal(low.segmentCount, 2);
  assert.equal(low.longest.count, 537);
  const high = session.saturationSummary('high', windowFirst, windowLast);
  assert.equal(high.satSamples, 0);
  assert.equal(high.segmentCount, 0);
  assert.equal(high.longest, null);
});

test('micro-vibration: exact peak-to-peak ticks per range, both discernible', () => {
  const hi = session.microVibration('high');
  const lo = session.microVibration('low');
  assert.equal(hi.p2pTicks, truth.ranges.high.microP2pTicks);
  assert.equal(lo.p2pTicks, truth.ranges.low.microP2pTicks);
  assert.ok(hi.p2pTicks >= DISCERNIBLE_TICKS);
  assert.ok(lo.discernible && hi.discernible);
  // the low range resolves the same vibration with far more ticks
  assert.ok(lo.p2pTicks > hi.p2pTicks * 10);
});

/* ---- recommendation ---- */

test('compare: recommends the high range (low clips, high discerns the micro-vibration)', () => {
  const cmp = session.compare();
  assert.equal(cmp.recommendation.verdict, 'ok');
  assert.equal(cmp.recommendation.rangeId, 'high');
  assert.ok(cmp.recommendation.reasons.length >= 2);
});

test('recommend: covers all branches', () => {
  const m = {
    ranges: [
      { id: 'high', label: '高档', tickG: 1e-6 },
      { id: 'low', label: '低档', tickG: 1e-7 },
    ],
  };
  const mk = (hiSat, loSat, hiP2p, loP2p) => ({
    high: { range: m.ranges[0], saturation: { satSamples: hiSat, segmentCount: hiSat ? 1 : 0 }, micro: { p2pTicks: hiP2p, discernible: hiP2p >= DISCERNIBLE_TICKS } },
    low: { range: m.ranges[1], saturation: { satSamples: loSat, segmentCount: loSat ? 1 : 0 }, micro: { p2pTicks: loP2p, discernible: loP2p >= DISCERNIBLE_TICKS } },
  });
  // both clean -> finer tick wins
  assert.equal(recommend(m, mk(0, 0, 100, 1000)).rangeId, 'low');
  // finer clips, coarser discerns -> coarser
  assert.equal(recommend(m, mk(0, 500, 100, 1000)).rangeId, 'high');
  // coarser clips, finer clean -> finer
  assert.equal(recommend(m, mk(500, 0, 100, 1000)).rangeId, 'low');
  // finer clips and coarser cannot discern the micro-vibration -> retest
  const r3 = recommend(m, mk(0, 500, 1, 1000));
  assert.equal(r3.verdict, 'retest');
  assert.equal(r3.rangeId, null);
  // both clip -> retest
  assert.equal(recommend(m, mk(10, 500, 100, 1000)).verdict, 'retest');
});

/* ---- calibration cross-check ---- */

test('calibrations: four independent records × two ranges, every error below one tick', () => {
  const cal = session.verifyCalibrations();
  assert.equal(cal.recordCount, 4);
  assert.equal(cal.checkCount, 24); // 4 records × 2 ranges × 3 points
  assert.equal(cal.pass, true);
  assert.ok(cal.maxErrorTicks < 1, `max error ${cal.maxErrorTicks} ticks`);
  for (const record of cal.records) {
    const ranges = new Set(record.checks.map((c) => c.range));
    assert.deepEqual([...ranges].sort(), ['high', 'low'], `${record.id} must cover both ranges`);
    for (const check of record.checks) assert.ok(check.errorTicks < 1);
  }
});

test('calibrations: an off-by-ticks reading fails the check', () => {
  const bad = structuredClone(manifestRaw);
  bad.calibrations[0].points[0].recordedTicks += 2; // two ticks off the reference
  const cal = verifyCalibrations(validateImpactManifest(bad));
  assert.equal(cal.pass, false);
  assert.ok(cal.maxErrorTicks >= 1);
  assert.equal(cal.records[0].checks[0].pass, false);
});

/* ---- sign-off and retrieval ---- */

test('sign: binds the choice to the SHA-256 of the chosen range record', async () => {
  const s = await ImpactSession.load({ manifestData: manifestRaw, memoryArrays: arrays });
  const rec = await s.sign('high', '检定员-01');
  const fileBytes = fs.readFileSync(path.join(dataDir, 'range-high.bin'));
  const expected = crypto.createHash('sha256').update(fileBytes).digest('hex');
  assert.equal(rec.recordSha256, expected);
  assert.equal(rec.chosenRange, 'high');
  assert.equal(rec.followedRecommendation, true);
  assert.equal(rec.calibration.records, 4);
  assert.ok(rec.calibration.maxErrorTicks < 1);
  await assert.rejects(() => s.sign('low', 'x'), /already signed/);
  s.destroy();
});

test('sign: blocked when calibration fails or verifier is empty', async () => {
  const s = await ImpactSession.load({ manifestData: manifestRaw, memoryArrays: arrays });
  await assert.rejects(() => s.sign('high', '  '), TypeError);
  const badRaw = structuredClone(manifestRaw);
  badRaw.calibrations[2].points[1].recordedTicks -= 3;
  const s2 = await ImpactSession.load({ manifestData: badRaw, memoryArrays: arrays });
  await assert.rejects(() => s2.sign('high', '检定员-01'), /calibration/);
  s.destroy();
  s2.destroy();
});

test('retrieve: hands back the exact original record of the signed range', async () => {
  const s = await ImpactSession.load({ manifestData: manifestRaw, memoryArrays: arrays });
  await assert.rejects(() => s.retrieve(), /not signed/);
  await s.sign('low', '检定员-02');
  const r = await s.retrieve();
  assert.equal(r.range, 'low');
  assert.equal(r.samples, manifest.samplesPerRange);
  const fileBytes = fs.readFileSync(path.join(dataDir, 'range-low.bin'));
  assert.equal(r.bytes.byteLength, fileBytes.length);
  assert.ok(Buffer.from(r.bytes).equals(fileBytes), 'retrieved bytes must equal the original record');
  assert.equal(r.sha256, crypto.createHash('sha256').update(fileBytes).digest('hex'));
  s.destroy();
});

/* ---- runsIn ---- */

test('runsIn: returns every run overlapping the window, in order', async () => {
  const rm = rangeManifest(manifest, manifest.ranges[1]);
  const runs = new RunIndex(rm);
  await runs.build(memorySource(rm, arrays.low));
  const all = runs.runsIn(0, rm.totalSamples);
  assert.equal(all.length, 2);
  assert.ok(all[0].last <= all[1].first);
  // window touching only the second run
  const one = runs.runsIn(all[1].first - 10, all[1].first + 10);
  assert.equal(one.length, 1);
  assert.equal(one[0].first, all[1].first);
  // empty window and empty region
  assert.equal(runs.runsIn(100, 100).length, 0);
  assert.equal(runs.runsIn(1000, 2000).length, 0);
});
