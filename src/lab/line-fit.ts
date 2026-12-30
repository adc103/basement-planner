/**
 * A wall found along one height: from a spot someone pointed at, the depth pictures' points in a thin band at that
 * height, close to the wall's line, are gathered along the wall as they look left and right, and a straight line is
 * fitted through them. Pointing above whatever stands in front of a wall (a couch, curtains, cabinets) fits the clear
 * part of it. Meters, x and z, y up.
 */
import type { DepthView } from './depth-decode.js';

/** Half the band's height. */
const BAND = 0.08, SUPPORT = 0.38;
/** The ceiling's own points spread this far down from it. */
const ROOF = 0.1;
/** Points further than this from the line so far are something else. */
const NEAR = 0.1;
const BIN = 0.05, REACH = 8, KEEP = 64;
/** A bin counts as seen with this many points; a run of unseen ones this long ends the wall. */
const SEEN = 4, GAP = 0.3;
/** Points out in the room, for the walls across this one: a grid of counts, this fine along the wall and out from it. */
const FINE_T = 0.02, FINE_S = 0.03, LOW_S = -0.3, GRID_T = Math.round((2 * REACH) / FINE_T), GRID_S = 84;
/** A wall across: looked for this close to the end, this straight, at least this long, within 25 degrees of square. */
const AROUND = 0.4, THIN = 0.035, LONG = 0.5, SQUARE = Math.tan((25 * Math.PI) / 180);
/** Where it crosses, along the wall, and the furthest of it seen, along and out. */
interface Side { t: number; far: [number, number] }

export class LineFit {
  /** Height of the band. */
  readonly h: number;
  /** Height the wall is read at: the same, or a little lower under the ceiling. */
  private readonly read: number;
  private readonly upper: number;
  // Nearby heights fill holes without outvoting the strip the user picked.
  private readonly fill = new Uint16Array(Math.round(2 * REACH / BIN));
  private readonly sumT: Float32Array | null;
  private readonly ax: number;
  private readonly az: number;
  /** The facing it started with, into the room; the line is measured from it. */
  private readonly n0: [number, number];
  private readonly bins: Float32Array[] = [];
  private readonly counts: Uint16Array;
  private readonly grid: Uint16Array | null;
  private side: [Side | null, Side | null] = [null, null];
  /** s = a + b t, s out from the start spot along n0, t along the wall. */
  a = 0;
  b = 0;
  pictures = 0;
  /** True when this depth image contributed wall or corner samples. */
  observed = false;

  /** `roof` is how high the ceiling is: the band stays clear of it, as ceiling points look like a wall across this one. Without `sides`, corners are not looked for. */
  constructor(at: [number, number, number], n: [number, number], roof = Infinity, sides = true) {
    this.read = Math.min(at[1], roof - ROOF - BAND);
    this.upper = roof - ROOF;
    this.ax = at[0]; this.h = at[1]; this.az = at[2];
    const l = Math.hypot(n[0], n[1]) || 1;
    this.n0 = [n[0] / l, n[1] / l];
    const count = Math.round((2 * REACH) / BIN);
    this.counts = new Uint16Array(count);
    this.sumT = sides ? new Float32Array(GRID_T * GRID_S) : null;
    this.grid = sides ? new Uint16Array(GRID_T * GRID_S) : null;
    for (let i = 0; i < count; i++) this.bins.push(new Float32Array(KEEP));
  }

  /** Adds a depth picture's points in the band. */
  add(v: DepthView, step = 1): void {
    const { width: w, height: hh, projection: p, pose: m, depth } = v;
    const [nx, nz] = this.n0, ux = -nz, uz = nx;
    this.observed = false;
    let any = false, sideSeen = false;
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
        if (Math.abs(up) > SUPPORT || up + this.read > this.upper || up + this.read < 0.15) continue;
        const extra = Math.abs(up) > BAND;
        if (extra && !this.grid) continue;
        const x = dd * across[c]!, y = dd * rise, z = -dd;
        const X = m[0]! * x + m[4]! * y + m[8]! * z + m[12]! - this.ax, Z = m[2]! * x + m[6]! * y + m[10]! * z + m[14]! - this.az;
        const t = X * ux + Z * uz, s = X * nx + Z * nz;
        const k = Math.floor((t + REACH) / BIN), out = s - this.a - this.b * t;
        if (k < 0 || k >= this.counts.length) continue;
        if (this.grid && out > 0.08) {
          const j = Math.floor((s - LOW_S) / FINE_S), i = Math.floor((t + REACH) / FINE_T) * GRID_S + j;
          if (j >= 0 && j < GRID_S && this.grid[i]! < 65535) { sideSeen = true; this.grid[i]!++; this.sumT![i]! += t; }
        }
        if (extra) {
          if (Math.abs(out) < 0.03 && this.fill[k]! < 65535) this.fill[k]!++;
          continue;
        }
        if (Math.abs(out) > NEAR) continue;
        const n = this.counts[k]!;
        // Keep the newest points once a bin is full, a few at a time.
        this.bins[k]![n < KEEP ? n : n % KEEP] = s;
        if (n < 65535) this.counts[k] = n + 1;
        any = true;
      }
    }
    if (!any && (!sideSeen || !this.pictures)) return;
    this.observed = true;
    if (any) { this.pictures++; this.refit(); }
    // Even a view of only the return wall can finish a corner.
    const [lo, hi] = this.run();
    this.side = [this.across(lo * BIN - REACH), this.across((hi + 1) * BIN - REACH)];
  }

  /** Bins seen, from the start spot outward until a gap. */
  private run(): [number, number] {
    const mid = Math.floor(REACH / BIN), gap = Math.round(GAP / BIN), ok = (k: number) => this.counts[k]! >= SEEN || this.fill[k]! >= 2 * SEEN;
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
    if (T[T.length - 1]! - T[0]! < 0.75) b = 0;
    this.a = a; this.b = b;
  }

  /**
   * The wall across this one at an end of it: the straightest long run of points standing out into the room there. It has
   * to start close to this wall, go on for a good half meter without a break and be roughly square to it, so a curtain's
   * fold or a lamp is not one. The corner is where the two lines cross, not where this wall's points ran out.
   */
  private across(end: number): Side | null {
    const grid = this.grid, pts: [number, number, number][] = [];
    if (!grid) return null;
    for (let k = Math.max(0, Math.floor((end - AROUND + REACH) / FINE_T)); k < Math.min(GRID_T, (end + AROUND + REACH) / FINE_T); k++)
      for (let j = 0; j < GRID_S; j++) {
        if (grid[k * GRID_S + j]! < 2) continue;
        const t = this.sumT![k * GRID_S + j]! / grid[k * GRID_S + j]!, s = (j + 0.5) * FINE_S + LOW_S;
        if (s - this.a - this.b * t > 0.12) pts.push([t, s, j]);
      }
    if (pts.length < 12) return null;
    const rows = new Uint8Array(GRID_S);
    let c = 0, k = 0, best = 0, seed = 12345;
    const pick = () => pts[(seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff) % pts.length]!;
    const tally = (c0: number, k0: number) => {
      rows.fill(0);
      for (const [t, s, j] of pts) if (Math.abs(t - c0 - k0 * s) < THIN) rows[j] = 1;
      let n = 0; for (const r of rows) n += r;
      return n;
    };
    for (let tries = 0; tries < 120; tries++) {
      const p = pick(), q = pick();
      if (Math.abs(p[1] - q[1]) < 0.2) continue;
      const k0 = (p[0] - q[0]) / (p[1] - q[1]), c0 = p[0] - k0 * p[1];
      if (Math.abs(k0 + this.b) > SQUARE) continue;
      const n = tally(c0, k0);
      if (n > best) { best = n; c = c0; k = k0; }
    }
    if (best * FINE_S < LONG) return null;
    for (let it = 0; it < 3; it++) {
      let n = 0, st = 0, ss = 0, sts = 0, sss = 0;
      for (const [t, s] of pts) if (Math.abs(t - c - k * s) < THIN) { n++; st += t; ss += s; sts += t * s; sss += s * s; }
      const den = n * sss - ss * ss;
      if (den < 1e-6) break;
      k = (n * sts - st * ss) / den; c = (st - k * ss) / n;
    }
    tally(c, k);
    // From this wall outward, up to the first real break.
    const from = (this.a + this.b * end - LOW_S) / FINE_S;
    let first = -1, last = -1;
    for (let j = 0; j < GRID_S; j++) if (rows[j]) { if (first < 0) { if (j - from > 0.4 / FINE_S) return null; first = j; } else if (j - last > 0.2 / FINE_S) break; last = j; }
    if (first < 0 || (last - first + 1) * FINE_S < LONG) return null;
    // For nearly square corners, use the median perpendicular position
    // instead of extrapolating a noisy slope through the unseen corner.
    if (Math.abs(k + this.b) < 0.035) {
      const intercepts: number[] = [];
      const sums = new Float64Array(GRID_S);
      const counts = new Uint16Array(GRID_S);
      for (const [t, s, j] of pts)
        if (j >= first && j <= last && Math.abs(t - c - k * s) < THIN) {
          sums[j]! += t + this.b * s; counts[j]!++;
        }
      for (let j = first; j <= last; j++) if (counts[j]) intercepts.push(sums[j]! / counts[j]!);
      intercepts.sort((x, y) => x - y);
      const mid = intercepts.length >> 1;
      c = (intercepts[mid]! + intercepts[(intercepts.length - 1) >> 1]!) / 2;
      k = -this.b;
    }
    const t = (c + k * this.a) / (1 - k * this.b), out = (last + 1) * FINE_S + LOW_S;
    return Math.abs(t - end) < AROUND ? { t, far: [c + k * out, out] } : null;
  }

  /** Whether each end (a, b) stops at a wall across this one: an inside corner. */
  corners(): [boolean, boolean] { return [this.side[0] !== null, this.side[1] !== null]; }

  /** How long the stretch seen is. */
  span(): number {
    const [lo, hi] = this.run();
    return this.pictures && (this.counts[lo]! >= SEEN || this.fill[lo]! >= 2 * SEEN) ? (hi - lo + 1) * BIN : 0;
  }

  /** The line's ends in x, z (at the corner where there is one), the way it faces, a spot on it, and how far the walls across go. */
  line(): { a: [number, number]; b: [number, number]; n: [number, number]; at: [number, number]; next: [[number, number] | null, [number, number] | null] } {
    const [lo, hi] = this.run(), [nx, nz] = this.n0, ux = -nz, uz = nx;
    const p = (t: number): [number, number] => {
      const s = this.a + this.b * t;
      return [this.ax + ux * t + nx * s, this.az + uz * t + nz * s];
    };
    const t0 = this.side[0]?.t ?? lo * BIN - REACH, t1 = this.side[1]?.t ?? (hi + 1) * BIN - REACH;
    const far = (q: Side | null): [number, number] | null => q && [this.ax + ux * q.far[0] + nx * q.far[1], this.az + uz * q.far[0] + nz * q.far[1]];
    const l = Math.hypot(1, this.b), n: [number, number] = [(nx - this.b * ux) / l, (nz - this.b * uz) / l];
    return { a: p(t0), b: p(t1), n, at: p((t0 + t1) / 2), next: [far(this.side[0]), far(this.side[1])] };
  }
}
