// Exact index of maximal flat runs sitting on the meter rails.
//
// Built once by streaming the whole record (never resident) in one pass.
// Each run is stored as a half-open [start, end) plus its rail, so a selection
// is answered by binary search, not by rescanning the selection. That is what
// makes 150k measurements cheap while keeping every measurement exact.
import { railValues, nsFor } from './measure.js';

const SCAN_CHUNK = 1 << 20;
export const CHUNK_SAMPLES = 128; // heatmap bucket; read chunk must be a multiple

export class RunIndex {
  #manifest;
  #starts;
  #ends;
  #rails; // 0 = top rail, 1 = bottom rail
  #built = false;

  constructor(manifest) {
    this.#manifest = manifest;
    this.#starts = [];
    this.#ends = [];
    this.#rails = [];
  }

  get built() { return this.#built; }
  get runCount() { return this.#starts.length; }
  get railSamples() {
    let n = 0;
    for (let i = 0; i < this.#starts.length; i++) n += this.#ends[i] - this.#starts[i];
    return n;
  }

  // incremental ingest state, shared by the single-pass loader
  #openStart = -1;
  #openRail = -1;
  #ingested = 0;

  /** Feed one chunk of the record; chunks must arrive in order. */
  ingest(globalStart, view) {
    const [top, bottom] = railValues(this.#manifest);
    for (let k = 0; k < view.length; k++) {
      const v = view[k];
      const rail = v === top ? 0 : v === bottom ? 1 : -1;
      const g = globalStart + k;
      if (rail === this.#openRail && rail !== -1) continue;
      if (this.#openRail !== -1) {
        this.#starts.push(this.#openStart);
        this.#ends.push(g);
        this.#rails.push(this.#openRail);
      }
      if (rail !== -1) {
        this.#openStart = g;
        this.#openRail = rail;
      } else {
        this.#openRail = -1;
      }
    }
    this.#ingested += view.length;
  }

  finish() {
    if (this.#openRail !== -1) {
      this.#starts.push(this.#openStart);
      this.#ends.push(this.#ingested);
      this.#rails.push(this.#openRail);
    }
    this.#built = true;
    return this;
  }

  async build(source, { onProgress } = {}) {
    const total = this.#manifest.totalSamples;
    let processed = 0;
    await source.scan(0, total, SCAN_CHUNK, (globalStart, view) => {
      this.ingest(globalStart, view);
      processed += view.length;
      onProgress?.(processed / total);
    });
    return this.finish();
  }

  /** Last run whose start is < x, or -1. */
  #lastStartBefore(x) {
    let lo = 0;
    let hi = this.#starts.length - 1;
    let ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (this.#starts[mid] < x) { ans = mid; lo = mid + 1; } else hi = mid - 1;
    }
    return ans;
  }

  /** Every run overlapping [first, last), in order, as {first, last, rail}. */
  runsIn(first, last) {
    if (!this.#built) throw new Error('RunIndex not built');
    const out = [];
    if (last <= first) return out;
    const i0 = this.#lastStartBefore(first);
    for (let i = Math.max(0, i0 - 1); i < this.#starts.length; i++) {
      const s = this.#starts[i];
      if (s >= last) break;
      const e = this.#ends[i];
      if (e <= first) continue;
      out.push({ first: s, last: e, rail: this.#rails[i] === 0 ? 'top' : 'bottom' });
    }
    return out;
  }

  /** The run with the most rail samples inside [first, last), ties -> earlier. */
  query(manifest, first, last) {
    if (!this.#built) throw new Error('RunIndex not built');
    if (last <= first) return null;
    const [top, bottom] = railValues(manifest);
    let best = null;
    const i0 = this.#lastStartBefore(first);
    // candidate one before the first start >= first (it may overlap the edge),
    // then walk forward while runs still intersect the selection.
    for (let i = Math.max(0, i0 - 1); i < this.#starts.length; i++) {
      const s = this.#starts[i];
      if (s >= last) break;
      const e = this.#ends[i];
      if (e <= first) continue;
      const overlapFirst = Math.max(first, s);
      const overlapLast = Math.min(last, e);
      const flatTogether = overlapLast - overlapFirst;
      const rail = this.#rails[i];
      const value = rail === 0 ? top : bottom;
      const cand = {
        rail: rail === 0 ? 'top' : 'bottom',
        value,
        plateauFirst: s,
        plateauLast: e,
        flatTogether,
        spanNs: nsFor(overlapLast - overlapFirst, manifest),
        flatNs: nsFor(flatTogether, manifest),
      };
      if (!best || flatTogether > best.flatTogether || (flatTogether === best.flatTogether && s < best.plateauFirst)) {
        best = cand;
      }
    }
    return best;
  }
}

export async function buildRunIndex(manifest, source, opts) {
  return new RunIndex(manifest).build(source, opts);
}
