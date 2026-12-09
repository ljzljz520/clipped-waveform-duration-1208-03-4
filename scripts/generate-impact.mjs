// Generates the impact-test demo: one shock recorded simultaneously on two
// ranges (high ±8 g, low ±0.5 g), 12,000,000 int32 samples per range.
// The low range clips (削顶) on the pulse; the high range stays clean but has
// a coarser tick. Deterministic output so tests can rely on truth.json.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = process.env.WV_IMPACT_DIR || path.join(root, 'data-impact');

const sampleRate = 20000;
const N = 12000000; // samples per range = 600 s
const fullScale = 8388607;
const minValue = -8388608;

const ranges = [
  { id: 'high', label: '高档 ±8 g', file: 'range-high.bin', fullScale, minValue, fullScaleG: 8 },
  { id: 'low', label: '低档 ±0.5 g', file: 'range-low.bin', fullScale, minValue, fullScaleG: 0.5 },
];

// impact geometry (sample indices, shared by both ranges)
const T0 = 6000000; // pulse centre, t = 300 s
const PULSE_FIRST = T0 - 600;
const PULSE_LEN = 1200; // one full 60 ms sine cycle, ±3 g
const RING_FIRST = T0 + 600;
const RING_LEN = 40000; // 2 s decaying micro-vibration, 60 µg @ 320 Hz
const impact = {
  windowFirst: T0 - 20000,
  windowLast: RING_FIRST + RING_LEN,
  microFirst: T0 + 2000,
  microLast: RING_FIRST + RING_LEN,
};

let seed = 0x1a2b3c4d;
function rand() {
  seed ^= seed << 13; seed >>>= 0;
  seed ^= seed >>> 17;
  seed ^= seed << 5; seed >>>= 0;
  return seed / 0x100000000;
}

function physicalG(i) {
  // 8 µg structural vibration plus ±3 µg noise; far below either rail
  let g = 8e-6 * Math.sin((2 * Math.PI * 55 * i) / sampleRate + 0.7) + (rand() + rand() + rand() - 1.5) * 2e-6;
  const k = i - PULSE_FIRST;
  if (k >= 0 && k < PULSE_LEN) g += 3.0 * Math.sin((2 * Math.PI * k) / PULSE_LEN);
  const r = i - RING_FIRST;
  if (r >= 0 && r < RING_LEN) g += 60e-6 * Math.sin((2 * Math.PI * 320 * r) / sampleRate) * Math.exp(-r / 12000);
  return g;
}

fs.mkdirSync(dataDir, { recursive: true });
const chunk = 1 << 20;
const truthRanges = {};

for (const range of ranges) {
  const tickG = range.fullScaleG / range.fullScale;
  const writer = fs.createWriteStream(path.join(dataDir, range.file));
  const runs = [];
  let openStart = -1;
  let openRail = -1;
  let microMin = Infinity;
  let microMax = -Infinity;
  for (let start = 0; start < N; start += chunk) {
    const end = Math.min(start + chunk, N);
    const buf = Buffer.allocUnsafe((end - start) * 4);
    for (let i = start; i < end; i++) {
      let ticks = Math.round(physicalG(i) / tickG);
      if (ticks > range.fullScale) ticks = range.fullScale;
      else if (ticks < range.minValue) ticks = range.minValue;
      buf.writeInt32LE(ticks, (i - start) * 4);
      const rail = ticks === range.fullScale ? 0 : ticks === range.minValue ? 1 : -1;
      if (rail !== openRail) {
        if (openRail !== -1) runs.push({ first: openStart, last: i, rail: openRail === 0 ? 'top' : 'bottom', count: i - openStart });
        openStart = rail !== -1 ? i : -1;
        openRail = rail;
      }
      if (i >= impact.microFirst && i < impact.microLast) {
        if (ticks < microMin) microMin = ticks;
        if (ticks > microMax) microMax = ticks;
      }
    }
    writer.write(buf);
  }
  if (openRail !== -1) runs.push({ first: openStart, last: N, rail: openRail === 0 ? 'top' : 'bottom', count: N - openStart });
  await new Promise((res, rej) => writer.end((e) => (e ? rej(e) : res())));
  const inWindow = runs.filter((r) => r.last > impact.windowFirst && r.first < impact.windowLast);
  truthRanges[range.id] = {
    clippedRuns: inWindow,
    satSamplesInWindow: inWindow.reduce((n, r) => n + r.count, 0),
    microP2pTicks: microMax - microMin,
    microMin,
    microMax,
  };
  console.log(`${range.id}: ${runs.length} clipped runs, micro p2p ${microMax - microMin} ticks`);
}

// four independent calibration records, each covering both ranges; the
// recorded ticks are the correctly rounded reference, so every error is the
// pure quantisation error (< 1 tick)
const calRefs = [
  { id: 'CAL-01', high: [2.5, -4.0, 0.125], low: [0.1, -0.25, 0.4] },
  { id: 'CAL-02', high: [6.0, -1.5, 0.02], low: [-0.05, 0.3, -0.45] },
  { id: 'CAL-03', high: [0.5, -7.5, 3.3], low: [0.42, -0.12, 0.06] },
  { id: 'CAL-04', high: [-0.75, 5.5, -2.2], low: [-0.3, 0.15, -0.08] },
];
const calibrations = calRefs.map((c) => ({
  id: c.id,
  label: `校准记录 ${c.id.slice(-2)}`,
  points: ranges.flatMap((range) =>
    c[range.id].map((referenceG) => ({
      range: range.id,
      referenceG,
      recordedTicks: Math.round(referenceG / (range.fullScaleG / range.fullScale)),
    })),
  ),
}));

const manifest = {
  version: 1,
  kind: 'impact-range-trial',
  format: 'int32le',
  impactId: 'IMP-2026-1209-01',
  sampleRate,
  samplesPerRange: N,
  impact,
  ranges,
  calibrations,
  generated: true,
};
fs.writeFileSync(path.join(dataDir, 'manifest.json'), JSON.stringify(manifest, null, 2));
fs.writeFileSync(path.join(dataDir, 'truth.json'), JSON.stringify({ impact, ranges: truthRanges }, null, 2));
console.log(`wrote 2 × ${N} samples (${((N * 4) / 1e6).toFixed(0)} MB each) to ${dataDir}`);
