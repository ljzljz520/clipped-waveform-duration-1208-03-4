// Browser end-to-end tests for the impact range trial-selection and sign-off.
// Serves the real 2 × 12M-sample record over byte ranges and drives the page
// as the verifier would: compare, review, sign, retrieve.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { createServer } from '../scripts/serve.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'data-impact/manifest.json'), 'utf8'));
const truth = JSON.parse(fs.readFileSync(path.join(root, 'data-impact/truth.json'), 'utf8'));
const fileHash = (f) => crypto.createHash('sha256').update(fs.readFileSync(path.join(root, 'data-impact', f))).digest('hex');

let server;
let baseUrl;
let browser;

before(async () => {
  server = createServer({ rootDir: root });
  await new Promise((res) => server.listen(0, '127.0.0.1', res));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({ args: ['--no-sandbox'] });
});

after(async () => {
  await browser?.close();
  await new Promise((res) => server.close(res));
});

async function openPage({ autoLoad = true } = {}) {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(`${baseUrl}/impact.html?load=${autoLoad ? '1' : '0'}`);
  await page.waitForFunction(() => window.__IMPACT);
  if (autoLoad) {
    await page.waitForFunction(() => window.__IMPACT.ready, null, { timeout: 120_000 });
  }
  return { page, errors };
}

test('streams both 12M-sample ranges with bounded Range requests', async () => {
  const { page, errors } = await openPage({ autoLoad: false });
  await page.evaluate(() => window.__IMPACT.load());
  await page.waitForFunction(() => window.__IMPACT.ready && !window.__IMPACT.state.loading, null, { timeout: 120_000 });

  const info = await page.evaluate(() => ({
    ranges: window.__IMPACT.session.rangeIds,
    samples: window.__IMPACT.session.manifest.samplesPerRange,
    calibrations: window.__IMPACT.session.manifest.calibrations.length,
  }));
  assert.deepEqual(info.ranges, ['high', 'low']);
  assert.equal(info.samples, 12000000);
  assert.equal(info.calibrations, 4);

  const sizes = await page.evaluate(() =>
    performance
      .getEntriesByType('resource')
      .filter((e) => /range-(high|low)\.bin$/.test(e.name))
      .map((e) => e.transferSize || e.encodedBodySize || 0),
  );
  const recordBytes = manifest.samplesPerRange * 4;
  assert.ok(sizes.length >= 20, `expected chunked range requests, got ${sizes.length}`);
  for (const sz of sizes) {
    assert.ok(sz > 0);
    assert.ok(sz <= 8 * 1024 * 1024, `a request transferred ${(sz / 1048576).toFixed(1)} MB; must stay bounded`);
  }
  const totalBytes = sizes.reduce((a, b) => a + b, 0);
  assert.ok(totalBytes < 2 * recordBytes * 2, `transferred ${(totalBytes / 1048576).toFixed(0)} MB for two ${(recordBytes / 1048576).toFixed(0)} MB records`);
  assert.equal(errors.length, 0, errors.join('\n'));
  await page.close();
});

test('comparison: clipped durations, micro-vibration and the recommendation', async () => {
  const { page, errors } = await openPage();
  const cmp = await page.evaluate(() => {
    const c = window.__IMPACT.compare();
    return {
      highSat: c.ranges.high.saturation.satSamples,
      lowSat: c.ranges.low.saturation.satSamples,
      lowSegments: c.ranges.low.saturation.segments.map((s) => [s.first, s.last, s.count, s.rail]),
      highMicro: c.ranges.high.micro.p2pTicks,
      lowMicro: c.ranges.low.micro.p2pTicks,
      highDiscernible: c.ranges.high.micro.discernible,
      recommendation: c.recommendation.rangeId,
      verdict: c.recommendation.verdict,
    };
  });
  assert.equal(cmp.highSat, 0);
  assert.equal(cmp.lowSat, truth.ranges.low.satSamplesInWindow);
  assert.deepEqual(
    cmp.lowSegments,
    truth.ranges.low.clippedRuns.map((r) => [r.first, r.last, r.count, r.rail]),
  );
  assert.equal(cmp.highMicro, truth.ranges.high.microP2pTicks);
  assert.equal(cmp.lowMicro, truth.ranges.low.microP2pTicks);
  assert.equal(cmp.highDiscernible, true);
  assert.equal(cmp.recommendation, 'high');
  assert.equal(cmp.verdict, 'ok');

  // clipped segments are listed and marked; candidate defaults to the recommendation
  const dom = await page.evaluate(() => ({
    clipRows: document.querySelectorAll('#clip-table tbody tr').length,
    metricRows: document.querySelectorAll('#range-metrics tbody tr').length,
    badge: document.getElementById('rec-badge').textContent,
    candidate: window.__IMPACT.state.candidate,
    firstClipText: document.querySelector('#clip-table tbody tr')?.textContent ?? '',
  }));
  assert.equal(dom.clipRows, 2);
  assert.equal(dom.metricRows, 2);
  assert.match(dom.badge, /高档/);
  assert.equal(dom.candidate, 'high');
  assert.match(dom.firstClipText, /5,999,432/);
  assert.equal(errors.length, 0, errors.join('\n'));
  await page.close();
});

test('calibration: four records cross-check both ranges, every error below one tick', async () => {
  const { page } = await openPage();
  const cal = await page.evaluate(() => window.__IMPACT.verify());
  assert.equal(cal.recordCount, 4);
  assert.equal(cal.checkCount, 24); // 4 records × 2 ranges × 3 points
  assert.equal(cal.pass, true);
  assert.ok(cal.maxErrorTicks < 1, `max error ${cal.maxErrorTicks} ticks`);
  for (const record of cal.records) {
    const ranges = new Set(record.checks.map((c) => c.range));
    assert.deepEqual([...ranges].sort(), ['high', 'low']);
    for (const check of record.checks) assert.ok(check.errorTicks < 1);
  }
  const dom = await page.evaluate(() => ({
    rows: document.querySelectorAll('#cal-table tbody tr').length,
    verdict: document.getElementById('cal-verdict').textContent,
    badCells: document.querySelectorAll('#cal-table td.bad').length,
  }));
  assert.equal(dom.rows, 24);
  assert.equal(dom.badCells, 0);
  assert.match(dom.verdict, /合格/);
  await page.close();
});

test('candidate switch to the complete comparison chart: P95 below 130 ms', async () => {
  const { page } = await openPage();
  // impact-window view (default)
  const r = await page.evaluate(() => window.__IMPACT.benchSwitch(60));
  console.log(`switch p50 ${r.p50.toFixed(2)} ms, p95 ${r.p95.toFixed(2)} ms, max ${r.max.toFixed(2)} ms (impact window)`);
  assert.equal(r.n, 60);
  assert.ok(r.p95 < 130, `P95 ${r.p95.toFixed(1)} ms exceeds the 130 ms budget`);
  // full-record view (12M points per lane) stays within the same budget
  const full = await page.evaluate(() => {
    window.__IMPACT.setView(0, window.__IMPACT.session.manifest.samplesPerRange);
    return window.__IMPACT.benchSwitch(20);
  });
  console.log(`switch p50 ${full.p50.toFixed(2)} ms, p95 ${full.p95.toFixed(2)} ms, max ${full.max.toFixed(2)} ms (full record)`);
  assert.ok(full.p95 < 130, `full-record P95 ${full.p95.toFixed(1)} ms exceeds the 130 ms budget`);
  await page.close();
});

test('raw segment review before signing shows both ranges, clipped samples exact', async () => {
  const { page, errors } = await openPage();
  const clip = truth.ranges.low.clippedRuns[0];
  const out = await page.evaluate(async ([f, l]) => {
    await window.__IMPACT.reviewSegment('low', f, l);
    const d = window.__IMPACT.state.detail;
    const off = f - d.first;
    return {
      window: [d.first, d.view.last],
      lowAtClip: d.samples.low[off],
      lowMidClip: d.samples.low[off + 200],
      highMaxInClip: Math.max(...d.samples.high.subarray(off, off + (l - f))),
      caption: document.getElementById('seg-caption').textContent,
    };
  }, [clip.first, clip.last]);
  assert.equal(out.lowAtClip, manifest.ranges[0].fullScale);
  assert.equal(out.lowMidClip, manifest.ranges[0].fullScale);
  assert.ok(out.highMaxInClip < manifest.ranges[0].fullScale, 'high range must not clip where low does');
  assert.match(out.caption, /点\/档/);
  assert.equal(errors.length, 0, errors.join('\n'));
  await page.close();
});

test('sign-off binds the choice; retrieval hands back the original record', async () => {
  const { page, errors } = await openPage();
  // sign button gates on load + calibration pass
  const rec = await page.evaluate(() => window.__IMPACT.sign('检定员-07'));
  assert.equal(rec.chosenRange, 'high');
  assert.equal(rec.verifier, '检定员-07');
  assert.equal(rec.followedRecommendation, true);
  assert.equal(rec.calibration.records, 4);
  assert.ok(rec.calibration.maxErrorTicks < 1);
  assert.equal(rec.recordSha256, fileHash('range-high.bin'), 'signed digest must match the original record');

  const dom = await page.evaluate(() => ({
    state: document.getElementById('sign-state').textContent,
    retrieveDisabled: document.getElementById('btn-retrieve').disabled,
    signDisabled: document.getElementById('btn-sign').disabled,
    result: document.getElementById('sign-result').textContent,
  }));
  assert.match(dom.state, /已签发/);
  assert.equal(dom.retrieveDisabled, false);
  assert.equal(dom.signDisabled, true);
  assert.ok(dom.result.includes(rec.recordSha256), 'signed record digest shown in the panel');

  const got = await page.evaluate(() => window.__IMPACT.retrieve());
  assert.equal(got.range, 'high');
  assert.equal(got.samples, 12000000);
  assert.equal(got.byteLength, 12000000 * 4);
  assert.equal(got.sha256, fileHash('range-high.bin'), 'retrieved record must equal the signed original');
  const confirm = await page.evaluate(() => document.getElementById('retrieve-result').textContent);
  assert.match(confirm, /已领回/);
  assert.match(confirm, /校验一致/);
  assert.equal(errors.length, 0, errors.join('\n'));
  await page.close();
});

test('comparison session adds less than 200 MiB of memory', async () => {
  const { page } = await openPage();
  const measureMem = () =>
    page.evaluate(async () => {
      if (performance.measureUserAgentSpecificMemory) {
        const { bytes } = await performance.measureUserAgentSpecificMemory();
        return bytes;
      }
      return performance.memory ? performance.memory.usedJSHeapSize : NaN;
    });
  await page.waitForTimeout(1500);
  const base = await measureMem();
  const clip = truth.ranges.low.clippedRuns[0];
  const samples = [];
  for (let i = 0; i < 30; i++) {
    await page.evaluate((id) => window.__IMPACT.switchCandidate(id), i % 2 ? 'low' : 'high');
    if (i % 3 === 0) {
      await page.evaluate(([f, l]) => window.__IMPACT.reviewSegment('low', f, l).then(() => 0), [clip.first, clip.last]);
    }
    if (i % 10 === 0) {
      await page.evaluate(() => window.__IMPACT.setView(0, 12000000));
    } else {
      await page.evaluate(([f, l]) => window.__IMPACT.setView(f, l), [manifest.impact.windowFirst, manifest.impact.windowLast]);
    }
    if (i % 5 === 0) samples.push(await measureMem());
  }
  samples.push(await measureMem());
  const growth = Math.max(...samples) - base;
  const mb = (n) => (n / 1048576).toFixed(1);
  console.log(`memory baseline ${mb(base)} MB, peak ${mb(Math.max(...samples))} MB, growth ${mb(growth)} MB`);
  assert.ok(growth <= 200 * 1048576, `comparison added ${mb(growth)} MiB (budget 200 MiB)`);
  await page.close();
});
