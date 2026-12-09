// Incremental SHA-256 (FIPS 180-4) over Uint8Array chunks.
// Pure and dependency-free so a 48 MB record can be hashed while streaming,
// never held whole. Cross-checked against node:crypto / crypto.subtle in tests.

const K = Uint32Array.from([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

const rotr = (x, n) => (x >>> n) | (x << (32 - n));

export class Sha256 {
  #h = Uint32Array.from([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  #block = new Uint8Array(64);
  #blockLen = 0;
  #length = 0;
  #w = new Uint32Array(64);
  #done = false;

  update(u8) {
    if (this.#done) throw new Error('sha256: digest already finalised');
    if (!(u8 instanceof Uint8Array)) {
      u8 = new Uint8Array(u8.buffer ?? u8, u8.byteOffset ?? 0, u8.byteLength ?? u8.length);
    }
    this.#length += u8.length;
    let off = 0;
    if (this.#blockLen > 0) {
      const take = Math.min(64 - this.#blockLen, u8.length);
      this.#block.set(u8.subarray(0, take), this.#blockLen);
      this.#blockLen += take;
      off += take;
      if (this.#blockLen === 64) {
        this.#compress(this.#block);
        this.#blockLen = 0;
      }
    }
    while (off + 64 <= u8.length) {
      this.#compress(u8.subarray(off, off + 64));
      off += 64;
    }
    if (off < u8.length) {
      this.#block.set(u8.subarray(off), 0);
      this.#blockLen = u8.length - off;
    }
    return this;
  }

  #compress(b) {
    const w = this.#w;
    for (let i = 0; i < 16; i++) {
      w[i] = (b[i * 4] << 24) | (b[i * 4 + 1] << 16) | (b[i * 4 + 2] << 8) | b[i * 4 + 3];
    }
    for (let i = 16; i < 64; i++) {
      const x = w[i - 15];
      const y = w[i - 2];
      const s0 = rotr(x, 7) ^ rotr(x, 18) ^ (x >>> 3);
      const s1 = rotr(y, 17) ^ rotr(y, 19) ^ (y >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
    }
    const h = this.#h;
    let a = h[0]; let b2 = h[1]; let c = h[2]; let d = h[3];
    let e = h[4]; let f = h[5]; let g = h[6]; let hh = h[7];
    for (let i = 0; i < 64; i++) {
      const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (hh + s1 + ch + K[i] + w[i]) | 0;
      const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b2) ^ (a & c) ^ (b2 & c);
      const t2 = (s0 + maj) | 0;
      hh = g; g = f; f = e; e = (d + t1) | 0;
      d = c; c = b2; b2 = a; a = (t1 + t2) | 0;
    }
    h[0] = (h[0] + a) | 0; h[1] = (h[1] + b2) | 0; h[2] = (h[2] + c) | 0; h[3] = (h[3] + d) | 0;
    h[4] = (h[4] + e) | 0; h[5] = (h[5] + f) | 0; h[6] = (h[6] + g) | 0; h[7] = (h[7] + hh) | 0;
  }

  digestHex() {
    if (this.#done) throw new Error('sha256: digest already finalised');
    this.#done = true;
    const bitLenHi = Math.floor(this.#length / 0x20000000);
    const bitLenLo = (this.#length * 8) >>> 0;
    const rem = this.#blockLen;
    const padLen = rem < 56 ? 56 - rem : 120 - rem;
    const tail = new Uint8Array(padLen + 8);
    tail[0] = 0x80;
    const dv = new DataView(tail.buffer);
    dv.setUint32(tail.length - 8, bitLenHi >>> 0);
    dv.setUint32(tail.length - 4, bitLenLo >>> 0);
    let off = 0;
    if (rem > 0) {
      this.#block.fill(0, rem);
      this.#block.set(tail.subarray(0, Math.min(tail.length, 64 - rem)), rem);
      this.#compress(this.#block);
      off = 64 - rem;
    }
    while (off < tail.length) {
      this.#block.fill(0);
      this.#block.set(tail.subarray(off, off + 64), 0);
      this.#compress(this.#block);
      off += 64;
    }
    let out = '';
    for (let i = 0; i < 8; i++) out += (this.#h[i] >>> 0).toString(16).padStart(8, '0');
    return out;
  }
}

export function sha256Hex(u8) {
  return new Sha256().update(u8).digestHex();
}
