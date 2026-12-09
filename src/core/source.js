// Streams int32 samples through HTTP Range requests.
//
// Nothing here ever holds the record: a fold/reduce reads one view at a time
// and discards it. A single chunk is cached so the heatmap pass and the
// saturation scan share the same bytes without a second round trip.
import { bandAt } from './manifest.js';

export class DataSourceError extends Error {
  constructor(message) {
    super(message);
    this.name = 'DataSourceError';
  }
}

const MIB = 1 << 20;
const MAX_CACHED_BYTES = 8 * MIB;

export class RangeSource {
  #manifest;
  #base;
  #cache = [];
  #cachedBytes = 0;

  constructor(manifest, baseDir = '') {
    this.#manifest = manifest;
    this.#base = baseDir;
  }

  get manifest() { return this.#manifest; }

  async fetchChunk(bandIdx, chunkStart, chunkCount) {
    const band = this.#manifest.bands[bandIdx];
    if (!band) throw new DataSourceError(`no band at index ${bandIdx}`);
    if (chunkStart < 0 || chunkCount <= 0 || chunkStart + chunkCount > band.length) {
      throw new DataSourceError(`chunk [${chunkStart}, ${chunkStart + chunkCount}) outside band ${band.id}`);
    }
    const cached = this.#find(bandIdx, chunkStart, chunkCount);
    if (cached) return cached.data;
    const offset = chunkStart * 4;
    const length = chunkCount * 4;
    const url = `${this.#base}${band.file}`;
    const res = await fetch(url, { headers: { Range: `bytes=${offset}-${offset + length - 1}` } });
    if (res.status !== 206) {
      if (res.status === 200) {
        throw new DataSourceError(`${band.file} ignored the Range request (status 200); the server must support byte ranges`);
      }
      throw new DataSourceError(`${band.file}: HTTP ${res.status}`);
    }
    const buf = await res.arrayBuffer();
    if (buf.byteLength !== length) {
      throw new DataSourceError(`${band.file}: expected ${length} bytes, got ${buf.byteLength}`);
    }
    const data = new Int32Array(buf);
    this.#remember({ bandIdx, chunkStart, chunkCount, data });
    return data;
  }

  #find(bandIdx, chunkStart, chunkCount) {
    for (let i = 0; i < this.#cache.length; i++) {
      const c = this.#cache[i];
      if (c.bandIdx === bandIdx && c.chunkStart === chunkStart && c.chunkCount === chunkCount) {
        if (i > 0) { this.#cache.splice(i, 1); this.#cache.unshift(c); }
        return c;
      }
    }
    return null;
  }

  #remember(entry) {
    this.#cache.unshift(entry);
    this.#cachedBytes += entry.chunkCount * 4;
    while (this.#cache.length > 1 && this.#cachedBytes > MAX_CACHED_BYTES) {
      const dropped = this.#cache.pop();
      this.#cachedBytes -= dropped.chunkCount * 4;
    }
  }

  /**
   * Fold over [first, last), reading through the given chunk size.
   * The visitor receives (globalStart, int32View, globalFirst) and must not retain the view.
   */
  async scan(first, last, chunkCount, visit) {
    if (!Number.isInteger(first) || !Number.isInteger(last)) throw new TypeError('scan bounds must be integers');
    if (first < 0 || last > this.#manifest.totalSamples || last <= first) throw new RangeError('scan out of range');
    if (!Number.isInteger(chunkCount) || chunkCount <= 0) throw new RangeError('chunkCount must be positive');
    let i = first;
    while (i < last) {
      const b = bandAt(this.#manifest, i);
      const band = this.#manifest.bands[b];
      const stop = Math.min(last, band.last);
      for (let s = i; s < stop; s += chunkCount) {
        const n = Math.min(chunkCount, stop - s);
        const view = await this.fetchChunk(b, s - band.first, n);
        visit(s, view, i, stop);
      }
      i = stop;
    }
  }
}

/** Server may be one of: http(s) base dir, or an injected range reader (tests). */
export function httpSource(manifest, baseDir) {
  return new RangeSource(manifest, baseDir);
}

/** Builds an in-memory source over a plain array — used by the Node tests. */
export function memorySource(manifest, array) {
  const src = {
    manifest,
    async fetchChunk(bandIdx, chunkStart, chunkCount) {
      const band = manifest.bands[bandIdx];
      const start = band.first + chunkStart;
      return array.subarray(start, start + chunkCount);
    },
    async scan(first, last, chunkCount, visit) {
      let i = first;
      while (i < last) {
        const b = bandAt(manifest, i);
        const band = manifest.bands[b];
        const stop = Math.min(last, band.last);
        for (let s = i; s < stop; s += chunkCount) {
          const n = Math.min(chunkCount, stop - s);
          visit(s, array.subarray(s, s + n), i, stop);
        }
        i = stop;
      }
    },
  };
  return src;
}
