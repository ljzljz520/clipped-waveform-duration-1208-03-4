// Browser end-to-end tests. Serves the real 30M-sample record over a
// byte-range-capable HTTP server and exercises the viewer as the app uses it.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { createServer } from '../scripts/serve.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'data/manifest.json'), 'utf8'));
const truth = JSON.parse(fs.readFileSync(path.join(root, 'data/truth.json'), 'utf8'));
const ex = Object.fromEntries(manifest.examples.map((e) => [e.id, e]));

let server;
let baseUrl;
let browser;

before(async () => {
  server = createServer({ rootDir: root });
  await new Promise((res) => server.listen(0, '127.0.0.1', res));
  const port = server.address().port;
  baseUrl = `http://127.0.0.1:${port}`;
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
  await page.goto(`${baseUrl}/index.html?load=${autoLoad ? '1' : '0'}`);
  await page.waitForFunction(() => window.__WV);
  if (autoLoad) {
    await page.waitForFunction(() => window.__WV.ready, null, { timeout: 120_000 });
  }
  return { page, errors };
}

const measure = (page, a, b) => page.evaluate(([a, b]) => window.__WV.measure(a, b), [a, b]);

test('streams the 30M record with byte ranges, never reading it whole', async () => {
  const { page, errors } = await openPage({ autoLoad: false });
  const info = await page.evaluate(() => ({
    total: window.__WV.session?.manifest.totalSamples ?? null,
    bands: window.__WV.session?.manifest.bands.length ?? null,
    railSamples: window.__WV.session?.railSamples ?? null,
  }));
  assert.equal(info.total, null, 'no session should exist before loading');
  // load through the real code path
  await page.evaluate(() => window.__WV.load());
  await page.waitForFunction(() => window.__WV.ready && !window.__WV.state.loading, null, { timeout: 120_000 });
  await page.waitForTimeout(300);

  const info2 = await page.evaluate(() => ({
    total: window.__WV.session.manifest.totalSamples,
    bands: window.__WV.session.manifest.bands.length,
    railSamples: window.__WV.session.railSamples,
  }));
  assert.equal(info2.total, 30000000);
  assert.equal(info2.bands, 3);
  assert.equal(info2.railSamples, truth.contactSamples);

  const recordBytes = manifest.totalSamples * 4;
  const sizes = await page.evaluate(() =>
    performance
      .getEntriesByType('resource')
      .filter((e) => /band-\d\.bin$/.test(e.name))
      .map((e) => e.transferSize || e.encodedBodySize || 0),
  );
  assert.ok(sizes.length >= 3, 'expected ranged band requests');
  for (const sz of sizes) {
    assert.ok(sz > 0);
    assert.ok(sz <= 8 * 1024 * 1024, `a band request transferred ${(sz / 1048576).toFixed(1)} MB; ranges must stay bounded`);
    assert.ok(sz < recordBytes, 'no single request may read the whole record');
  }
  // total bytes across all band requests stay far below 4x the record
  const totalBytes = sizes.reduce((a, b) => a + b, 0);
  assert.ok(totalBytes < recordBytes * 2, `transferred ${(totalBytes / 1048576).toFixed(1)} MB for a ${(recordBytes / 1048576).toFixed(1)} MB record`);
  assert.equal(errors.length, 0, errors.join('\n'));
  await page.close();
});

test('saturated plateau and one-tick control give different verdicts', async () => {
  const { page } = await openPage();
  const sat = await measure(page, ...ex.sat.select);
  const ctl = await measure(page, ...ex.control.select);
  assert.equal(sat.saturated, true, 'saturated plateau must be flagged');
  assert.equal(sat.value, manifest.fullScale);
  assert.equal(sat.plateauFirst, 6000000);
  assert.equal(sat.plateauLast, 6008000);
  // the flat top is exactly 0.4 s (8000 points) of in-box rail samples
  assert.equal(sat.flatTogether, 8000);
  assert.equal(sat.spanNs, 400_000_000);
  assert.equal(ctl.saturated, false, 'one tick below the rail must not be flagged');
  assert.equal(ctl.value, null);
  assert.equal(ctl.flatTogether, 0);
  // identical box width in samples and identical flat shape, opposite verdicts
  assert.equal(sat.count, ctl.count);
  assert.equal(ctl.plateauFirst, null);
  // the control sits exactly one tick under the rail
  const maxInBox = await page.evaluate(([a, b]) => window.__WV.session.rangeMax(a, b), ex.control.select);
  assert.equal(manifest.fullScale - maxInBox, 1);
  await page.close();
});

test('left, middle and right clipping all measure the in-box intersection', async () => {
  const { page } = await openPage();
  const left = await measure(page, ...ex.left.select);
  const mid = await measure(page, ...ex.middle.select);
  const right = await measure(page, ...ex.right.select);
  assert.equal(left.flatTogether, 5000); // plate 6,000,000..6,008,000, box ends 6,005,000
  assert.equal(mid.flatTogether, 8000);
  assert.equal(right.flatTogether, 2000); // box starts 6,006,000
  assert.equal(left.spanNs, Math.round((5000 * 1e9) / manifest.sampleRate));
  assert.equal(mid.spanNs, Math.round((8000 * 1e9) / manifest.sampleRate));
  assert.equal(right.spanNs, Math.round((2000 * 1e9) / manifest.sampleRate));
  // reporting the full plateau length regardless of clipping
  for (const m of [left, mid, right]) {
    assert.equal(m.plateauFirst, 6000000);
    assert.equal(m.plateauLast, 6008000);
  }
  // the box-to-plateau overhang is visible to the app
  assert.equal(ex.left.select[1] - left.plateauFirst, 5000);
  assert.equal(right.plateauLast - ex.right.select[0], 2000);
  await page.close();
});

test('cross-band selection intersects both original bands', async () => {
  const { page } = await openPage();
  const m = await measure(page, ...ex.cross.select);
  assert.equal(m.bands.length, 2);
  assert.deepEqual(m.bands.map((b) => b.id), ['A', 'B']);
  assert.equal(m.bands[0].overlapLast, 12000000);
  assert.equal(m.bands[1].overlapFirst, 12000000);
  assert.equal(m.bands.reduce((n, b) => n + b.overlapCount, 0), m.count);
  await page.close();
});

test('negative rail and record-tail plateaus are measured correctly', async () => {
  const { page } = await openPage();
  const bottom = await measure(page, ...ex.bottom.select);
  assert.equal(bottom.saturated, true);
  assert.equal(bottom.rail, 'bottom');
  assert.equal(bottom.value, manifest.minValue);
  const tail = await measure(page, ...ex.tail.select);
  assert.equal(tail.saturated, true);
  assert.equal(tail.plateauLast, 30000000);
  assert.equal(tail.flatTogether, 5000);
  await page.close();
});

test('selection clamped to the record still reports the original range', async () => {
  const { page } = await openPage();
  const m = await measure(page, -10, 30000001);
  assert.equal(m.first, 0);
  assert.equal(m.last, 30000000);
  assert.equal(m.count, 30000000);
  assert.equal(m.bands.length, 3);
  const empty = await measure(page, 100, 100);
  assert.equal(empty.empty, true);
  assert.equal(empty.saturated, false);
  await page.close();
});

test('UI flow: example selection, jump back to original band, overhang shown', async () => {
  const { page, errors } = await openPage();
  // pick the cross-band example, which lands on band A (its first sample)
  await page.evaluate((id) => {
    const sel = document.getElementById('examples');
    sel.value = id;
    sel.dispatchEvent(new Event('change'));
  }, 'cross');
  await page.waitForFunction(() => window.__WV.state.measure?.saturated && window.__WV.state.measure.plateauFirst === 11996000);
  let view = await page.evaluate(() => window.__WV.state.view);
  assert.equal(view.first, 0);
  assert.equal(view.last, 12000000);
  // jump moves focus to the band the selection starts in; for the tail example
  // that band is C
  await page.evaluate((id) => {
    const sel = document.getElementById('examples');
    sel.value = id;
    sel.dispatchEvent(new Event('change'));
  }, 'tail');
  await page.waitForFunction(() => window.__WV.state.measure?.plateauFirst === 29995000);
  await page.evaluate(() => window.__WV.jump());
  view = await page.evaluate(() => window.__WV.state.view);
  assert.equal(view.first, 22000000);
  assert.equal(view.last, 30000000);
  // the result panel shows the plateau edges and the overhang
  const panel = await page.evaluate(() => ({
    verdict: document.getElementById('verdict').textContent,
    start: document.getElementById('plateau-start').textContent,
    end: document.getElementById('plateau-end').textContent,
    outside: document.getElementById('outside').textContent,
    duration: document.getElementById('metric-duration').textContent,
  }));
  assert.match(panel.verdict, /饱和/);
  assert.match(panel.start, /29,995,000/);
  assert.match(panel.end, /30,000,000/);
  assert.match(panel.duration, /ms|s/);
  assert.equal(errors.length, 0, errors.join('\n'));
  await page.close();
});

test('dragging a box on the band canvas selects samples and measures them', async () => {
  const { page, errors } = await openPage();
  // first jump to band A's start so the canvas shows 0..12,000,000
  await page.evaluate(() => window.__WV.jump());
  await page.waitForTimeout(200);
  const box = await page.locator('#band').boundingBox();
  // drag from ~50.0% to ~50.4% of band A: 6,000,000 .. 6,048,000
  const x0 = box.x + box.width * 0.5;
  const x1 = box.x + box.width * 0.504;
  const y = box.y + box.height * 0.5;
  await page.mouse.move(x0, y);
  await page.mouse.down();
  await page.mouse.move(x1, y, { steps: 5 });
  await page.mouse.up();
  await page.waitForFunction(() => window.__WV.state.measure != null);
  const st = await page.evaluate(() => ({
    sel: window.__WV.state.selection,
    m: window.__WV.state.measure && {
      first: window.__WV.state.measure.first,
      last: window.__WV.state.measure.last,
      saturated: window.__WV.state.measure.saturated,
      flatTogether: window.__WV.state.measure.flatTogether,
    },
  }));
  // the drag spans the 6,000,000 plateau start, so it must be saturated
  assert.ok(st.m.saturated, 'drag across the plateau start should be saturated');
  assert.equal(st.m.first, 6000000);
  assert.ok(st.m.flatTogether > 0 && st.m.flatTogether <= 8000);
  // the manually visible selection fields agree with the measured range
  const fields = await page.evaluate(() => ({
    first: Number(document.getElementById('sel-first').value),
    last: Number(document.getElementById('sel-last').value),
  }));
  assert.equal(fields.first, st.m.first);
  assert.equal(errors.length, 0, errors.join('\n'));
  await page.close();
});

test('a server that ignores Range is rejected instead of silently slurping', async () => {
  const noRange = createServer({ rootDir: root, noRange: true });
  await new Promise((res) => noRange.listen(0, '127.0.0.1', res));
  const port = noRange.address().port;
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(`http://127.0.0.1:${port}/index.html?load=1`);
  await page.waitForFunction(() => window.__WV);
  await page.waitForFunction(() => !window.__WV.ready && /载入失败/.test(document.getElementById('status-text').textContent), null, { timeout: 30_000 });
  const status = await page.evaluate(() => document.getElementById('status-text').textContent);
  assert.match(status, /Range|416|status 200/);
  assert.equal(await page.evaluate(() => window.__WV.ready), false);
  await page.close();
  await new Promise((res) => noRange.close(res));
});

test('150,000 measurements complete within 2 s on one core', async () => {
  const { page } = await openPage();
  const r = await page.evaluate(() => window.__WV.bench(150000));
  assert.equal(r.n, 150000);
  assert.ok(r.elapsedMs < 2000, `150k measurements took ${r.elapsedMs.toFixed(1)} ms (budget 2000 ms)`);
  // warm-up sanity: measurements are still exact under load
  const m = await measure(page, ...ex.sat.select);
  assert.equal(m.saturated, true);
  assert.equal(m.flatTogether, 8000);
  await page.close();
});

test('10 reloads add at most 32 MiB of resident memory', async () => {
  const { page } = await openPage({ autoLoad: false });
  const measureMem = async () => {
    const m = await page.evaluate(async () => {
      if (performance.measureUserAgentSpecificMemory) {
        const { bytes } = await performance.measureUserAgentSpecificMemory();
        return bytes;
      }
      return performance.memory ? performance.memory.usedJSHeapSize : NaN;
    });
    return m;
  };
  await page.evaluate(() => window.__WV.load());
  await page.waitForFunction(() => window.__WV.ready, null, { timeout: 120_000 });
  // settle, then baseline after the first load
  await page.waitForTimeout(1500);
  const base = await measureMem();
  const samples = [];
  for (let i = 0; i < 10; i++) {
    await page.evaluate(() => window.__WV.load());
    await page.waitForFunction(() => window.__WV.ready && !window.__WV.state.loading, null, { timeout: 120_000 });
    await page.waitForTimeout(300);
    samples.push(await measureMem());
  }
  const growth = Math.max(...samples) - base;
  const mb = (n) => (n / 1024 / 1024).toFixed(1);
  console.log(`memory baseline ${mb(base)} MB, peak-after-reloads ${mb(Math.max(...samples))} MB, growth ${mb(growth)} MB`);
  assert.ok(growth <= 32 * 1024 * 1024, `memory grew ${mb(growth)} MiB across 10 reloads (budget 32 MiB)`);
  await page.close();
});
