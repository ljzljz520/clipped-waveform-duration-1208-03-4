// Manifest validation and band geometry. Pure, no I/O.

export class ManifestError extends Error {
  constructor(message, field) {
    super(message);
    this.name = 'ManifestError';
    this.field = field;
  }
}

/** True when every band account is complete and safe to read from. */
export function validateManifest(m) {
  if (!m || typeof m !== 'object') throw new ManifestError('manifest is not an object');
  if (m.format !== 'int32le') throw new ManifestError(`unsupported format ${JSON.stringify(m.format)}`, 'format');
  if (!Number.isInteger(m.totalSamples) || m.totalSamples <= 0) throw new ManifestError('totalSamples must be a positive integer', 'totalSamples');
  if (!Number.isFinite(m.sampleRate) || m.sampleRate <= 0) throw new ManifestError('sampleRate must be > 0', 'sampleRate');
  if (!Number.isInteger(m.fullScale) || m.fullScale <= 0) throw new ManifestError('fullScale must be a positive integer', 'fullScale');
  if (!Number.isInteger(m.minValue) || m.minValue >= 0) throw new ManifestError('minValue must be a negative integer', 'minValue');
  if (!Array.isArray(m.bands) || m.bands.length === 0) throw new ManifestError('bands must be a non-empty array', 'bands');

  let expectFirst = 0;
  const ids = new Set();
  const names = new Set();
  for (const [i, band] of m.bands.entries()) {
    if (!band || typeof band.id !== 'string' || !band.id) throw new ManifestError(`band ${i} has no id`, 'bands');
    if (ids.has(band.id)) throw new ManifestError(`duplicate band id ${band.id}`, 'bands');
    ids.add(band.id);
    if (typeof band.file !== 'string' || !band.file) throw new ManifestError(`band ${band.id} has no file`, 'bands');
    if (!/^[a-zA-Z0-9._-]+$/.test(band.file) || band.file === '.' || band.file === '..') {
      throw new ManifestError(`band ${band.id} has an unsafe file name`, 'bands');
    }
    if (names.has(band.file)) throw new ManifestError(`duplicate band file ${band.file}`, 'bands');
    names.add(band.file);
    if (!Number.isInteger(band.first) || !Number.isInteger(band.last) || band.last <= band.first) {
      throw new ManifestError(`band ${band.id} has an invalid range`, 'bands');
    }
    if (band.first !== expectFirst) {
      throw new ManifestError(`band ${band.id} starts at ${band.first}, expected ${expectFirst} (bands must be contiguous)`, 'bands');
    }
    band.length = band.last - band.first;
    expectFirst = band.last;
  }
  if (expectFirst !== m.totalSamples) {
    throw new ManifestError(`bands cover ${expectFirst} samples but totalSamples is ${m.totalSamples}`, 'totalSamples');
  }

  const examples = m.examples ?? [];
  if (!Array.isArray(examples)) throw new ManifestError('examples must be an array', 'examples');
  for (const [i, ex] of examples.entries()) {
    if (!ex || typeof ex.id !== 'string' || !ex.id) throw new ManifestError(`example ${i} has no id`, 'examples');
    const s = ex.select;
    if (!Array.isArray(s) || s.length !== 2) throw new ManifestError(`example ${ex.id} has no select pair`, 'examples');
    if (!inRange(s[0], m.totalSamples) || !inRange(s[1], m.totalSamples) || s[1] <= s[0]) {
      throw new ManifestError(`example ${ex.id} select is out of range or empty`, 'examples');
    }
  }
  return normalizeManifest(m);
}

function inRange(i, total) {
  return Number.isInteger(i) && i >= 0 && i <= total;
}

function normalizeManifest(m) {
  const bands = m.bands.map((b) => ({
    id: b.id,
    label: b.label ?? b.id,
    file: b.file,
    first: b.first,
    last: b.last,
    length: b.length,
    device: b.device ?? null,
    channel: b.channel ?? null,
    recordedAt: b.recordedAt ?? null,
  }));
  return {
    version: m.version ?? 1,
    format: 'int32le',
    totalSamples: m.totalSamples,
    sampleRate: m.sampleRate,
    samplePeriodNs: Math.round(1e9 / m.sampleRate),
    fullScale: m.fullScale,
    minValue: m.minValue,
    railSpan: m.fullScale - m.minValue,
    bands,
    examples: (m.examples ?? []).map((ex) => ({
      id: ex.id,
      label: ex.label ?? ex.id,
      first: ex.first ?? ex.select[0],
      last: ex.last ?? ex.select[1],
      select: [ex.select[0], ex.select[1]],
      note: ex.note ?? '',
    })),
  };
}

/** Index of the band containing global sample i. Binary search over contiguous bands. */
export function bandAt(manifest, i) {
  const { bands, totalSamples } = manifest;
  if (!Number.isInteger(i) || i < 0 || i >= totalSamples) return -1;
  let lo = 0;
  let hi = bands.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (i < bands[mid].first) hi = mid - 1;
    else if (i >= bands[mid].last) lo = mid + 1;
    else return mid;
  }
  return -1;
}
