// Per-bucket aggregation over the whole record, exact at bucket resolution.
//
// Stores min, max and a saturation flag per CHUNK_SAMPLES samples. Buckets are
// contiguous across band boundaries (index ranges do not reset per band), so a
// screen column maps to one contiguous bucket span and no per-sample search is
// needed. A bucket is flagged saturated only if some sample in it sits exactly
// on a rail, which keeps the overview and the zoomed measurement in agreement.
import { CHUNK_SAMPLES } from './runs.js';
import { railValues } from './measure.js';

const READ_CHUNK = 1 << 20; // multiple of CHUNK_SAMPLES
const EMPTY_MIN = 0x7fffffff;
const EMPTY_MAX = -0x80000000;

export class BucketIndex {
  #manifest;
  #min;
  #max;
  #sat;
  #bucketStart;
  #built = false;

  constructor(manifest) {
    this.#manifest = manifest;
    const perBand = manifest.bands.map((b) => Math.ceil(b.length / CHUNK_SAMPLES));
    const bandStart = [];
    let acc = 0;
    for (const n of perBand) { bandStart.push(acc); acc += n; }
    this.bands = { perBand, bandStart, total: acc };
    this.#bucketStart = Int32Array.from(bandStart);
    this.#min = new Int32Array(acc).fill(EMPTY_MIN);
    this.#max = new Int32Array(acc).fill(EMPTY_MAX);
    this.#sat = new Uint8Array(acc);
  }

  get built() { return this.#built; }
  get bucketCount() { return this.bands.total; }

  /** Global sample index -> contiguous global bucket index, or -1. */
  bucketOf(i) {
    const { bands } = this.#manifest;
    if (i < 0 || i >= this.#manifest.totalSamples) return -1;
    let lo = 0;
    let hi = bands.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (i < bands[mid].first) hi = mid - 1;
      else if (i >= bands[mid].last) lo = mid + 1;
      else return this.#bucketStart[mid] + Math.floor((i - bands[mid].first) / CHUNK_SAMPLES);
    }
    return -1;
  }

  /** Feed one chunk (in order); updates the buckets the chunk touches. */
  ingest(globalStart, view) {
    const [top, bottom] = railValues(this.#manifest);
    const bands = this.#manifest.bands;
    let k = 0;
    while (k < view.length) {
      const g = globalStart + k;
      const bandIdx = this.#bandIdxOf(g);
      const band = bands[bandIdx];
      const into = (g - band.first) % CHUNK_SAMPLES;
      const n = Math.min(CHUNK_SAMPLES - into, view.length - k);
      const bucket = this.#bucketStart[bandIdx] + Math.floor((g - band.first) / CHUNK_SAMPLES);
      let mn = this.#min[bucket];
      let mx = this.#max[bucket];
      let sat = this.#sat[bucket];
      for (let j = k; j < k + n; j++) {
        const v = view[j];
        if (v < mn) mn = v;
        if (v > mx) mx = v;
        if (v === top) sat |= 1;
        else if (v === bottom) sat |= 2;
      }
      this.#min[bucket] = mn;
      this.#max[bucket] = mx;
      this.#sat[bucket] = sat;
      k += n;
    }
  }

  finish() {
    this.#built = true;
    return this;
  }

  async build(source) {
    await source.scan(0, this.#manifest.totalSamples, READ_CHUNK, (globalStart, view) => this.ingest(globalStart, view));
    return this.finish();
  }

  #bandIdxOf(i) {
    const { bands } = this.#manifest;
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

  /**
   * Column data for [first, last) at `columns` resolution. Each column unions
   * the exact bucket min/max/sat it overlaps. Returns first/last for the caller.
   */
  columns(first, last, columns) {
    const span = (last - first) / columns;
    const min = new Int32Array(columns);
    const max = new Int32Array(columns);
    const sat = new Uint8Array(columns);
    for (let c = 0; c < columns; c++) {
      const a = Math.floor(first + c * span);
      const b = Math.min(last, Math.max(a + 1, Math.ceil(first + (c + 1) * span)));
      const ba = this.bucketOf(a);
      const bb = this.bucketOf(b - 1);
      let mn = EMPTY_MIN;
      let mx = EMPTY_MAX;
      let s = 0;
      if (ba >= 0 && bb >= ba) {
        for (let k = ba; k <= bb; k++) {
          if (this.#min[k] === EMPTY_MIN) continue;
          if (this.#min[k] < mn) mn = this.#min[k];
          if (this.#max[k] > mx) mx = this.#max[k];
          s |= this.#sat[k];
        }
      }
      min[c] = mn === EMPTY_MIN ? 0 : mn;
      max[c] = mx === EMPTY_MAX ? 0 : mx;
      sat[c] = s;
    }
    const out = { first, last, min, max, sat, span, columns };
    return out;
  }

  /** Exact max over [first, last) at bucket resolution. */
  rangeMax(first, last) {
    if (last <= first) return null;
    const ba = this.bucketOf(first);
    const bb = this.bucketOf(last - 1);
    if (ba < 0 || bb < ba) return null;
    let mx = EMPTY_MAX;
    for (let k = ba; k <= bb; k++) if (this.#max[k] > mx) mx = this.#max[k];
    return mx === EMPTY_MAX ? null : mx;
  }

  /** Exact min over [first, last) at bucket resolution. */
  rangeMin(first, last) {
    if (last <= first) return null;
    const ba = this.bucketOf(first);
    const bb = this.bucketOf(last - 1);
    if (ba < 0 || bb < ba) return null;
    let mn = EMPTY_MIN;
    for (let k = ba; k <= bb; k++) if (this.#min[k] < mn) mn = this.#min[k];
    return mn === EMPTY_MIN ? null : mn;
  }
}
