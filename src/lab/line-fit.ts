/** The selected strip owns the wall. Parallel strips can corroborate it and
 * see around obstacles, but never vote a different face into place. Meters, Y up. */
import { wallAt, type DepthView } from './depth-decode.js';

/** Half the band's height. */
const BAND = 0.08;
const STRIDE = 0.4;
// Evidence for one grid cell, independent of pixel count.
const PRIMARY = 1, SECONDARY = 2, REPEATED = 4;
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
interface Side { confirmed: boolean; t: number; far: [number, number] }

/** Two samples per second. Retain references to decoded frames, never copy pixels. */
export class DepthHistory {
  private readonly frames: { at: number; view: DepthView }[] = [];

  clear(): void { this.frames.length = 0; }

  remember(view: DepthView, at: number): void {
    if (at - (this.frames.at(-1)?.at ?? -Infinity) < 500) return;
    this.frames.push({ view, at });
    if (this.frames.length > 24) this.frames.shift();
  }

  recent(current: DepthView, now: number): DepthView[] {
    return this.frames.filter(f => f.at >= now - 12000 && f.view !== current).map(f => f.view);
  }
}

/** Clip a high selection at the ceiling instead of moving the strip down
 * onto the top of a curtain. The same limits govern aim, face and corners. */
export function selectedBand(y: number, roof: number): [number, number] {
  const center = Math.max(.2, Math.min(y, roof - ROOF));
  return [center - BAND, Math.min(center + BAND, roof - ROOF)];
}

export class LineFit {
  /** Height of the band. */
  readonly h: number;
  /** Height the wall is read at: the same, or a little lower under the ceiling. */
  readonly read: number;
  readonly strip: [number, number];
  private readonly roof: number;
  private readonly ax: number;
  private readonly az: number;
  /** The facing it started with, into the room; the line is measured from it. */
  private readonly n0: [number, number];
  private readonly scratch = new Float32Array(KEEP);
  private readonly bins: Float32Array[] = [];
  private readonly counts: Uint16Array;
  private readonly extra = new Float64Array(2 * REACH / BIN);
  private readonly weight = new Float64Array(2 * REACH / BIN);
  private readonly sample?: { sums: Float64Array; hits: Uint16Array };
  private readonly pending: DepthView[];
  private readonly seen: Uint16Array | null;
  private frame = 0;
  private readonly heights: Uint8Array | null;
  private readonly grid: Uint16Array | null;
  private side: [Side | null, Side | null] = [null, null];
  /** s = a + b t, s out from the start spot along n0, t along the wall. */
  a = 0;
  b = 0;
  pictures = 0;

  /** `roof` is how high the ceiling is: the band stays clear of it, as ceiling points look like a wall across this one. Without `sides`, corners are not looked for. */
  constructor(at: [number, number, number], n: [number, number], roof = Infinity, sides = true, history: DepthView[] = [], balanced = false) {
    this.pending = history.slice();
    this.roof = roof;
    const center = Math.max(.2, Math.min(at[1], roof - ROOF - BAND));
    this.strip = balanced ? selectedBand(at[1],roof) : [center - BAND, center + BAND];
    this.read = (this.strip[0] + this.strip[1]) / 2;
    this.ax = at[0]; this.h = at[1]; this.az = at[2];
    const l = Math.hypot(n[0], n[1]) || 1;
    this.n0 = [n[0] / l, n[1] / l];
    const count = Math.round((2 * REACH) / BIN);
    this.counts = new Uint16Array(count);
    if (balanced) this.sample = { sums: new Float64Array(count), hits: new Uint16Array(count) };
    this.seen = sides ? new Uint16Array(GRID_T * GRID_S) : null;
    this.heights = sides ? new Uint8Array(GRID_T * GRID_S) : null;
    this.grid = sides ? new Uint16Array(GRID_T * GRID_S) : null;
    for (let i = 0; i < count; i++) this.bins.push(new Float32Array(KEEP));
  }

  add(v: DepthView, step = 1): void {
    // Establish the selected strip first. Amortize history over live updates,
    // solving once per update. History alone cannot advance confirmation.
    if (!this.collect(v, step)) return;
    if (this.pictures) {
      for (let i = 0; i < 4 && this.pending.length; i++) this.collect(this.pending.pop()!, 2, 0.035);
    }
    this.pictures++;
    this.solve();
  }

  /** Historical samples use a tighter tolerance and alternate pixel parity to avoid missing thin returns. */
  private collect(v: DepthView, step: number, tolerance = NEAR): boolean {
    const { width: w, height: hh, projection: p, pose: m, depth } = v;
    const [nx, nz] = this.n0, ux = -nz, uz = nx;
    this.frame++;
    const sample = this.sample;
    const halfBand = (this.strip[1] - this.strip[0]) / 2;
    if (sample) { sample.sums.fill(0); sample.hits.fill(0); }
    let any = false;
    // Height first, from numbers worked out once per row and column: nearly every point is out of the band.
    const across = new Float32Array(w);
    for (let c = this.frame % step; c < w; c += step) across[c] = (((c + 0.5) / w) * 2 - 1 + p[8]!) / p[0]!;
    const eyeOffset = (m[12]! - this.ax) * nx + (m[14]! - this.az) * nz;
    const m1 = m[1]!, m5 = m[5]!, m9 = m[9]!, m13 = m[13]! - this.read;
    for (let r = (this.frame >> 1) % step; r < hh; r += step) {
      const rise = (1 - ((r + 0.5) / hh) * 2 + p[9]!) / p[5]!, base = m5 * rise - m9;
      for (let c = this.frame % step; c < w; c += step) {
        const dd = depth[r * w + c]!;
        if (!(dd > 0.3 && dd < 6)) continue;
        const up = dd * (m1 * across[c]! + base) + m13;
        const band = Math.round(up / STRIDE);
        // In plane mode the face and both return lines use the same
        // selected strip. Lower curtains must not seed a nearer corner.
        if (sample && Math.abs(up) > halfBand) continue;
        if (Math.abs(up - band * STRIDE) > BAND || Math.abs(band) > 2) continue;
        if (band && (!this.grid || up + this.read < 0.15 || up + this.read > this.roof - ROOF)) continue;
        // During the sweep, use the central +/-45 degrees horizontally. Outer rays
        // distorted the fitted angle in Quest captures. Keep full coverage for aiming.
        if (this.grid && Math.abs(across[c]!) > 1) continue;
        const x = dd * across[c]!, y = dd * rise, z = -dd;
        const X = m[0]! * x + m[4]! * y + m[8]! * z + m[12]! - this.ax, Z = m[2]! * x + m[6]! * y + m[10]! * z + m[14]! - this.az;
        const t = X * ux + Z * uz, s = X * nx + Z * nz;
        const k = Math.floor((t + REACH) / BIN), out = s - this.a - this.b * t;
        if (k < 0 || k >= this.counts.length) continue;
        if (this.grid && out > 0.08) {
          const j = Math.floor((s - LOW_S) / FINE_S), i = Math.floor((t + REACH) / FINE_T) * GRID_S + j;
          if (j >= 0 && j < GRID_S) {
            if (this.seen![i] && this.seen![i] !== this.frame) this.heights![i]! |= REPEATED;
            this.seen![i] = this.frame;
            this.heights![i]! |= band ? SECONDARY : PRIMARY;
            this.grid[i] = Math.min(65535, this.grid[i]! + (band ? 1 : 3));
          }
        }
        if (band) {
          // Only near-coplanar points, weighted by incidence. Neither a large
          // cabinet nor many frames can outvote the selected strip.
          if (Math.abs(out) > 0.03) continue;
          const incidence = (eyeOffset - s) / dd;
          const weight = incidence * incidence / (1 + across[c]! ** 2 + rise ** 2);
          this.extra[k]! += s * weight; this.weight[k]! += weight;
          continue;
        }
        if (Math.abs(out) > tolerance) continue;
        if (sample) { sample.sums[k] += s; sample.hits[k]++; continue; }
        const n = this.counts[k]!;
        // Keep the newest points once a bin is full, a few at a time.
        this.bins[k]![n < KEEP ? n : n % KEEP] = s;
        if (n < 65535) this.counts[k] = n + 1;
        any = true;
      }
    }
    // Cap each frame at one visibility threshold per 5 cm section. A dense
    // 320 px patch now has the same weight as four hits at 160 px. Sparse
    // patches keep their actual hit count and cannot bridge a gap alone.
    if (sample) for (let k = 0; k < sample.hits.length; k++) {
      const hits = sample.hits[k];
      if (!hits) continue;
      const n = this.counts[k], mean = sample.sums[k] / hits, weight = Math.min(SEEN, hits);
      for (let i = 0; i < weight; i++) this.bins[k][(n + i) % KEEP] = mean;
      this.counts[k] = Math.min(65535, n + weight);
      any = true;
    }
    return any;
  }

  private solve(): void {
    this.refit();
    const [lo, hi] = this.run();
    this.side = [this.across(lo * BIN - REACH), this.across((hi + 1) * BIN - REACH)];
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
      // Sort a copy so the rolling history stays in capture order.
      const s = this.scratch;
      s.set(this.bins[k]!);
      if (n < KEEP) s.fill(Infinity, n);
      s.sort();
      const anchor = s[n >> 1]!, w = this.weight[k]!;
      const delta = w ? this.extra[k]! / w - anchor : 0;
      T.push((k + 0.5) * BIN - REACH);
      S.push(anchor + (Math.abs(delta) < 0.03 ? delta * Math.min(w / 30, 0.25) : 0));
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

  /**
   * The wall across this one at an end of it: the straightest long run of points standing out into the room there. It has
   * to start close to this wall, go on for a good half meter without a break and be roughly square to it, so a curtain's
   * fold or a lamp is not one. The corner is where the two lines cross, not where this wall's points ran out.
   */
  private across(end: number): Side | null {
    const grid = this.grid, pts: [number, number, number, number, number][] = [];
    if (!grid) return null;
    for (let k = Math.max(0, Math.floor((end - AROUND + REACH) / FINE_T)); k < Math.min(GRID_T, (end + AROUND + REACH) / FINE_T); k++)
      for (let j = 0; j < GRID_S; j++) {
        if (grid[k * GRID_S + j]! < 4) continue;
        const t = (k + 0.5) * FINE_T - REACH, s = (j + 0.5) * FINE_S + LOW_S;
        if (s - this.a - this.b * t > 0.12) pts.push([t, s, j, Math.min(16, grid[k * GRID_S + j]! / 3), this.heights![k * GRID_S + j]!]);
      }
    if (pts.length < 12) return null;
    const rows = new Uint8Array(GRID_S);
    let c = 0, k = 0, best = 0, seed = 12345;
    const pick = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return pts[Math.floor((seed / 0x100000000) * pts.length)]!;
    };
    // Score by distinct 3 cm rows. Repeated support breaks ties without letting one dense patch win.
    const tally = (c0: number, k0: number) => {
      rows.fill(0);
      for (let i = 0; i < pts.length; i++) {
        const p = pts[i]!;
        if (Math.abs(p[0] - c0 - k0 * p[1]) < THIN) rows[p[2]] = Math.max(rows[p[2]]!, p[3]);
      }
      let n = 0;
      for (let i = 0; i < rows.length; i++) if (rows[i]) n += 1 + rows[i]! / 16;
      return n;
    };
    // Test square returns at fixed intervals before sampling arbitrary slopes. An angled
    // wall still wins when it explains substantially more of the measured surface.
    for (let t = end - AROUND; t <= end + AROUND; t += FINE_T / 2) {
      const c0 = t + this.b * (this.a + this.b * t), n = tally(c0, -this.b);
      if (n > best) { best = n; c = c0; k = -this.b; }
    }
    best *= 1.15;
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
      for (const [t, s, , w] of pts) if (Math.abs(t - c - k * s) < THIN) {
        n += w; st += w * t; ss += w * s; sts += w * t * s; sss += w * s * s;
      }
      if (k === -this.b && n) { c = (st - k * ss) / n; continue; }
      const den = n * sss - ss * ss;
      if (den < 1e-6) break;
      k = (n * sts - st * ss) / den; c = (st - k * ss) / n;
    }
    tally(c, k);
    let support = 0;
    for (const row of rows) if (row) support++;
    if (support * FINE_S < LONG) return null;
    // From this wall outward, up to the first real break.
    const from = (this.a + this.b * end - LOW_S) / FINE_S;
    let first = -1, last = -1;
    for (let j = 0; j < GRID_S; j++) if (rows[j]) { if (first < 0) { if (j - from > 0.4 / FINE_S) return null; first = j; } else if (j - last > 0.2 / FINE_S) break; last = j; }
    if (first < 0 || (last - first + 1) * FINE_S < LONG) return null;
    const t = (c + k * this.a) / (1 - k * this.b), out = (last + 1) * FINE_S + LOW_S;
    // Count actual along-wall coverage per height, not the number of pixels.
    // PlaneSurvey checks vertical coverage within the selected strip.
    rows.fill(0);
    for (const [u, s, j, , mask] of pts) if (j >= first && j <= last && Math.abs(u - c - k * s) < THIN) rows[j]! |= mask;
    let primary = 0, other = 0, repeated = 0;
    for (const mask of rows) {
      if (mask & PRIMARY) primary++;
      if (mask & SECONDARY) other++;
      if (mask & REPEATED) repeated++;
    }
    if (primary < 4) return null;
    const confirmed = primary * FINE_S >= 0.3 && (this.sample !== undefined || other * FINE_S >= 0.3) && repeated * FINE_S >= 0.24;
    return Math.abs(t - end) < AROUND ? { confirmed, t, far: [c + k * out, out] } : null;
  }

  /** Whether each end (a, b) stops at a wall across this one: an inside corner. */
  corners(): [boolean, boolean] { return [this.side[0] !== null, this.side[1] !== null]; }

  confirmed(): [boolean, boolean] {
    return this.pending.length ? [false, false] : [!!this.side[0]?.confirmed, !!this.side[1]?.confirmed];
  }

  /** How long the stretch seen is. */
  span(): number {
    const [lo, hi] = this.run();
    return this.counts[lo]! >= SEEN ? (hi - lo + 1) * BIN : 0;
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

/** Estimate a guide at the actual depth point. No previously fitted wall
 * or room geometry participates in picking the next face. */
export function fitWallAt(v: DepthView, at: [number,number,number], eye: ArrayLike<number>, roof: number, planes: boolean) {
  const wall = wallAt(v,at,eye,.25,planes ? selectedBand(at[1],roof) : undefined);
  if (!wall) return null;
  const fit = new LineFit(at,wall.n,roof,false,[],planes);
  fit.add(v);
  return fit.span() >= .3 ? fit.line() : null;
}
