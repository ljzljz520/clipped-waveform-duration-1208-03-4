// Ties the manifest, streamed source and both indices into one loadable
// session. A session owns a bounded amount of state (the run list, the bucket
// grid and one detail window) and never the record itself.
import { validateManifest, bandAt } from './manifest.js';
import { normalizeSelection, saturationResult } from './measure.js';
import { RangeSource, memorySource } from './source.js';
import { RunIndex, CHUNK_SAMPLES } from './runs.js';
import { BucketIndex } from './heatmap.js';

export const DETAIL_MAX_SAMPLES = 262144;
// Straddles CHUNK_SAMPLES so one read chunk maps cleanly onto buckets.
const LOAD_CHUNK = CHUNK_SAMPLES * 8192; // 128 * 8192 = 1,048,576 samples (4 MB)

export class Session {
  #source;
  #runs;
  #buckets;

  constructor(manifest, source, runs, buckets) {
    this.manifest = manifest;
    this.#source = source;
    this.#runs = runs;
    this.#buckets = buckets;
    this.destroyed = false;
  }

  static async load({ manifestData, manifestUrl, baseDir = '', source, memoryArray, onProgress } = {}) {
    let raw = manifestData;
    if (!raw) {
      const url = manifestUrl ?? `${baseDir}manifest.json`;
      const res = await fetch(url);
      if (!res.ok) throw new Error(`manifest fetch failed: HTTP ${res.status}`);
      raw = await res.json();
    }
    const manifest = validateManifest(raw);
    const src = source ?? (memoryArray ? memorySource(manifest, memoryArray) : new RangeSource(manifest, baseDir));

    const runs = new RunIndex(manifest);
    const buckets = new BucketIndex(manifest);
    // one streaming pass feeds both indices, so the record is read exactly once
    let processed = 0;
    await src.scan(0, manifest.totalSamples, LOAD_CHUNK, (globalStart, view) => {
      runs.ingest(globalStart, view);
      buckets.ingest(globalStart, view);
      processed += view.length;
      onProgress?.(processed / manifest.totalSamples, 'scan');
    });
    runs.finish();
    buckets.finish();
    onProgress?.(1, 'done');
    return new Session(manifest, src, runs, buckets);
  }

  get runCount() { return this.#runs.runCount; }
  get railSamples() { return this.#runs.railSamples; }
  get bucketCount() { return this.#buckets.bucketCount; }
  get chunkSamples() { return CHUNK_SAMPLES; }

  normalize(first, last) {
    return normalizeSelection(this.manifest, first, last);
  }

  /** Synchronous, exact measurement of an already-normalised selection. */
  measure(selection) {
    if (this.destroyed) throw new Error('session destroyed');
    return saturationResult(this.manifest, selection, this.#runs.query(this.manifest, selection.first, selection.last));
  }

  measureRange(first, last) {
    return this.measure(this.normalize(first, last));
  }

  bandsFor(selection) {
    return this.measure(selection).bands;
  }

  bucketColumns(first, last, columns) {
    if (this.destroyed) throw new Error('session destroyed');
    return this.#buckets.columns(first, last, columns);
  }

  rangeMax(first, last) {
    return this.#buckets.rangeMax(first, last);
  }

  /** Reads raw samples for the detail strip, bounded to DETAIL_MAX_SAMPLES. */
  async readSamples(first, last) {
    if (this.destroyed) throw new Error('session destroyed');
    if (last <= first) return new Int32Array(0);
    if (last - first > DETAIL_MAX_SAMPLES) throw new RangeError(`detail window too large (${last - first})`);
    const out = new Int32Array(last - first);
    await this.#source.scan(first, last, CHUNK_SAMPLES, (globalStart, view) => {
      out.set(view, globalStart - first);
    });
    return out;
  }

  bandAt(i) { return this.manifest.bands[bandAt(this.manifest, i)] ?? null; }

  destroy() {
    this.destroyed = true;
    this.#source = null;
  }
}
