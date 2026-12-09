// Generates the demo recording: 30,000,000 int32 samples spread over three
// band files. Deterministic output so tests can rely on truth.json.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = process.env.WV_DATA_DIR || path.join(root, 'data');
const fullScale = 8388607;
const minValue = -8388608;
const sampleRate = 20000;
const totalSamples = 30000000;

const bands = [
  { id: 'A', label: '带 A', first: 0, last: 12000000, file: 'band-0.bin', device: '加速度计 ADX-01', channel: 'CH1', recordedAt: '2026-12-08T09:12:00.000Z' },
  { id: 'B', label: '带 B', first: 12000000, last: 22000000, file: 'band-1.bin', device: '加速度计 ADX-01', channel: 'CH1', recordedAt: '2026-12-08T09:22:00.000Z' },
  { id: 'C', label: '带 C', first: 22000000, last: 30000000, file: 'band-2.bin', device: '加速度计 ADX-01', channel: 'CH1', recordedAt: '2026-12-08T09:38:40.000Z' },
];

// [first, last, value]
const plateaus = [
  [6000000, 6008000, fullScale],      // saturated flat top, 8000 pts = 400 ms
  [7000000, 7008000, fullScale - 1],  // control: same 400 ms shape, one tick below
  [11996000, 12004000, fullScale],    // saturated flat top straddling band A/B
  [29995000, 30000000, fullScale],    // saturated, runs into the end of the record
  [3000000, 3004000, minValue],       // negative rail flat bottom
  [15000000, 15002000, fullScale],    // 2000 pt saturated flat top in band B
];
const contacts = [5000000, 9000000, 9000001]; // isolated / 2-point touch of the upper rail

const examples = [
  { id: 'sat', label: '饱和整平带 0.4 s（= 量程上限）', first: 5996000, last: 6012000, select: [5996000, 6012000], note: '整段平顶恰好等于满量程，判为饱和，时长为框内交集。' },
  { id: 'control', label: '非饱和带 0.4 s（只差一个刻度）', first: 6996000, last: 7012000, select: [6996000, 7012000], note: '同样平整的 400 ms 平台，但比满量程低 1 个刻度，不判饱和。' },
  { id: 'left', label: '从平台左侧截取', first: 5980000, last: 6020000, select: [5980000, 6005000], note: '框的右沿落在平顶内部，只计框内交集。' },
  { id: 'middle', label: '从平台中间截取', first: 5980000, last: 6020000, select: [5999000, 6009000], note: '框完全盖住平顶两端，取整段。' },
  { id: 'right', label: '从平台右侧截取', first: 5980000, last: 6020000, select: [6006000, 6020000], note: '框的左沿落在平顶内部，只计框内交集。' },
  { id: 'cross', label: '跨带平顶（带 A → 带 B）', first: 11990000, last: 12010000, select: [11990000, 12010000], note: '平顶跨越两条原始带，计量仍按框内交集。' },
  { id: 'tail', label: '记录末端的平顶', first: 29990000, last: 30000000, select: [29990000, 30000000], note: '平顶被记录末尾截断，框内即全部可见部分。' },
  { id: 'bottom', label: '负向平底（= 量程下限）', first: 2996000, last: 3008000, select: [2998000, 3006000], note: '碰到下限的平底同样是饱和，只是方向为负。' },
];

let seed = 0x2545f491;
function rand() {
  seed ^= seed << 13; seed >>>= 0;
  seed ^= seed >>> 17;
  seed ^= seed << 5; seed >>>= 0;
  return seed / 0x100000000;
}

// value overrides
const overrides = new Map();
for (const [a, b, v] of plateaus) {
  for (let i = a; i < b; i++) overrides.set(i, v);
}
for (const i of contacts) overrides.set(i, fullScale);

function valueAt(i) {
  const o = overrides.get(i);
  if (o !== undefined) return o;
  // 55 Hz structural vibration plus broadband noise; never reaches the rail
  // on its own, so every rail sample is one placed deliberately above.
  const phase = (2 * Math.PI * 55 * i) / sampleRate;
  const slow = 380000 * Math.sin(phase) + 120000 * Math.sin(phase * 0.173 + 1.1);
  const noise = (rand() + rand() + rand() - 1.5) * 90000;
  let v = Math.round(slow + noise);
  if (v > fullScale - 1000) v = fullScale - 1000;
  if (v < minValue + 1000) v = minValue + 1000;
  return v;
}

fs.mkdirSync(dataDir, { recursive: true });
// Write each band as its own contiguous run of samples, chunked within the band.
const chunk = 1 << 20;
const writers = bands.map((b) => fs.createWriteStream(path.join(dataDir, b.file)));
for (let bi = 0; bi < bands.length; bi++) {
  const band = bands[bi];
  for (let start = band.first; start < band.last; start += chunk) {
    const end = Math.min(start + chunk, band.last);
    const buf = Buffer.allocUnsafe((end - start) * 4);
    for (let i = start; i < end; i++) buf.writeInt32LE(valueAt(i), (i - start) * 4);
    writers[bi].write(buf);
  }
}
await Promise.all(writers.map((w) => new Promise((res, rej) => w.end((e) => (e ? rej(e) : res())))));

const truthRuns = plateaus.map(([a, b, v]) => ({ first: a, last: b, length: b - a, value: v, saturated: v === fullScale || v === minValue }));
const truth = {
  saturatedRuns: truthRuns,
  contacts,
  // every sample sitting exactly on either rail
  contactSamples: truthRuns.filter((r) => r.saturated).reduce((n, r) => n + r.length, 0) + contacts.length,
};

const manifest = {
  version: 1,
  format: 'int32le',
  totalSamples,
  sampleRate,
  fullScale,
  minValue,
  bands,
  examples,
  generated: true,
};
fs.writeFileSync(path.join(dataDir, 'manifest.json'), JSON.stringify(manifest, null, 2));
fs.writeFileSync(path.join(dataDir, 'truth.json'), JSON.stringify(truth, null, 2));
console.log(`wrote ${totalSamples} samples (${(totalSamples * 4 / 1e6).toFixed(0)} MB) in ${bands.length} bands to ${dataDir}`);
