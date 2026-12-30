/**
 * A wall found along one height: from a spot someone pointed at, the depth pictures' points in a thin band at that
 * height, close to the wall's line, are gathered along the wall as they look left and right, and a straight line is
 * fitted through them. Pointing above whatever stands in front of a wall (a couch, curtains, cabinets) fits the clear
 * part of it. Meters, x and z, y up.
 */
import type { DepthView } from './depth-decode.js';

/** Half the band's height. */
const BAND = 0.08;
/** The ceiling's own points spread this far down from it. */
const ROOF = 0.1;
/** Points further than this from the line so far are something else. */
const NEAR = 0.1;
const BIN = 0.05, REACH = 8, KEEP = 64;
/** A bin counts as seen with this many points; a run of unseen ones this long ends the wall. */
const SEEN = 4, GAP = 0.3;
/** A side wall at an end shows as points out from the line there, both close to it and further out. */
const SIDE = 12;

export class LineFit {
  /** Height of the band. */
  readonly h: number;
  /** Height the wall is read at: the same, or a little lower under the ceiling. */
  private readonly read: number;
  private readonly ax: number;
  private readonly az: number;
  /** The facing it started with, into the room; the line is measured from it. */
  private readonly n0: [number, number];
  private readonly bins: Float32Array[] = [];
  private readonly counts: Uint16Array;
  /** Points standing out into the room from the line, by bin: 0.15 to 0.5 m out, and 0.5 to 1.2 m. */
  private readonly close: Uint16Array;
  private readonly far: Uint16Array;
  /** s = a + b t, s out from the start spot along n0, t along the wall. */
  a = 0;
  b = 0;
  pictures = 0;

  /** `roof` is how high the ceiling is: the band stays clear of it, as ceiling points look like a wall across this one. */
  constructor(at: [number, number, number], n: [number, number], roof = Infinity) {
    this.read = Math.min(at[1], roof - ROOF - BAND);
    this.ax = at[0]; this.h = at[1]; this.az = at[2];
    const l = Math.hypot(n[0], n[1]) || 1;
    this.n0 = [n[0] / l, n[1] / l];
    const count = Math.round((2 * REACH) / BIN);
    this.counts = new Uint16Array(count);
    this.close = new Uint16Array(count);
    this.far = new Uint16Array(count);
    for (let i = 0; i < count; i++) this.bins.push(new Float32Array(KEEP));
  }

  /** Adds a depth picture's points in the band. */
  add(v: DepthView, step = 1): void {
    const { width: w, height: hh, projection: p, pose: m, depth } = v;
    const [nx, nz] = this.n0, ux = -nz, uz = nx;
    let any = false;
    // Height first, from numbers worked out once per row and column: nearly every point is out of the band.
    const across = new Float32Array(w);
    for (let c = 0; c < w; c += step) across[c] = (((c + 0.5) / w) * 2 - 1 + p[8]!) / p[0]!;
    const m1 = m[1]!, m5 = m[5]!, m9 = m[9]!, m13 = m[13]! - this.read;
    for (let r = 0; r < hh; r += step) {
      const rise = (1 - ((r + 0.5) / hh) * 2 + p[9]!) / p[5]!, base = m5 * rise - m9;
      for (let c = 0; c < w; c += step) {
        const dd = depth[r * w + c]!;
        if (!(dd > 0.3 && dd < 6)) continue;
        const up = dd * (m1 * across[c]! + base) + m13;
        if (up > BAND || up < -BAND) continue;
        const x = dd * across[c]!, y = dd * rise, z = -dd;
        const X = m[0]! * x + m[4]! * y + m[8]! * z + m[12]! - this.ax, Z = m[2]! * x + m[6]! * y + m[10]! * z + m[14]! - this.az;
        const t = X * ux + Z * uz, s = X * nx + Z * nz;
        const k = Math.floor((t + REACH) / BIN), out = s - this.a - this.b * t;
        if (k < 0 || k >= this.counts.length) continue;
        if (out > 0.15 && out < 1.2) { const side = out < 0.5 ? this.close : this.far; if (side[k]! < 65535) side[k]!++; }
        if (Math.abs(out) > NEAR) continue;
        const n = this.counts[k]!;
        // Keep the newest points once a bin is full, a few at a time.
        this.bins[k]![n < KEEP ? n : n % KEEP] = s;
        if (n < 65535) this.counts[k] = n + 1;
        any = true;
      }
    }
    if (!any) return;
    this.pictures++;
    this.refit();
  }

  /** Bins seen, from the start spot outward until a gap. */
  private run(): [number, number] {
    const mid = Math.floor(REACH / BIN), gap = Math.round(GAP / BIN), ok = (k: number) => this.counts[k]! >= SEEN;
    let lo = mid, hi = mid, miss = 0;
    for (let k = mid; k >= 0; k--) { if (ok(k)) { lo = k; miss = 0; } else if (++miss > gap) break; }
    miss = 0;
    for (let k = mid; k < this.counts.length; k++) { if (ok(k)) { hi = k; miss = 0; } else if (++miss > gap) break; }
    return [lo, hi];
  }

  private refit(): void {
    const [lo, hi] = this.run(), T: number[] = [], S: number[] = [];
    for (let k = lo; k <= hi; k++) {
      const n = Math.min(this.counts[k]!, KEEP);
      if (n < SEEN) continue;
      const s = Array.from(this.bins[k]!.subarray(0, n)).sort((x, y) => x - y);
      T.push((k + 0.5) * BIN - REACH); S.push(s[n >> 1]!);
    }
    if (T.length < 3) { if (T.length) this.a = S.reduce((x, y) => x + y, 0) / S.length; return; }
    let a = this.a, b = this.b, tol = 0.06;
    for (let it = 0; it < 5; it++) {
      let n = 0, st = 0, ss = 0, stt = 0, sts = 0;
      for (let i = 0; i < T.length; i++) {
        if (Math.abs(S[i]! - a - b * T[i]!) > tol) continue;
        n++; st += T[i]!; ss += S[i]!; stt += T[i]! * T[i]!; sts += T[i]! * S[i]!;
      }
      const den = n * stt - st * st;
      if (n < 3 || den < 1e-6) break;
      b = (n * sts - st * ss) / den; a = (ss - b * st) / n; tol = Math.max(0.02, tol * 0.6);
    }
    // A short stretch can't say much about the angle.
    if (this.span() < 0.8) b = 0;
    this.a = a; this.b = b;
  }

  /** Whether each end (a, b) has been seen to stop at a side wall: an inside corner. */
  corners(): [boolean, boolean] {
    const [lo, hi] = this.run();
    const side = (k0: number, k1: number) => {
      let c = 0, f = 0;
      for (let k = Math.max(0, k0); k <= Math.min(this.counts.length - 1, k1); k++) { c += this.close[k]!; f += this.far[k]!; }
      return c >= SIDE && f >= SIDE;
    };
    return [side(lo - 3, lo + 2), side(hi - 2, hi + 3)];
  }

  /** How long the stretch seen is. */
  span(): number {
    const [lo, hi] = this.run();
    return this.counts[lo]! >= SEEN ? (hi - lo + 1) * BIN : 0;
  }

  /** The line's ends in x, z, the way it faces now, and a spot on it. */
  line(): { a: [number, number]; b: [number, number]; n: [number, number]; at: [number, number] } {
    const [lo, hi] = this.run(), [nx, nz] = this.n0, ux = -nz, uz = nx;
    const p = (t: number): [number, number] => {
      const s = this.a + this.b * t;
      return [this.ax + ux * t + nx * s, this.az + uz * t + nz * s];
    };
    const t0 = lo * BIN - REACH, t1 = (hi + 1) * BIN - REACH;
    const l = Math.hypot(1, this.b), n: [number, number] = [(nx - this.b * ux) / l, (nz - this.b * uz) / l];
    return { a: p(t0), b: p(t1), n, at: p((t0 + t1) / 2) };
  }
}
