/**
 * Finds a room's walls from depth pictures taken while someone looks around. Meters, y up, floor at 0.
 * Nothing is asked of them: flat upright surfaces are gathered into walls, each with what is known of its ends.
 * Where that guess is wrong (curtains or shelves in front of a wall), they can point at the real wall once: a pin.
 */

export interface DepthView {
  width: number;
  height: number;
  /** Distance along the view axis for each pixel, meters, 0 where there is none; first row at the top. */
  depth: Float32Array;
  /** Column-major, as WebXR gives them. */
  projection: ArrayLike<number>;
  pose: ArrayLike<number>;
}
/** corner: meets another wall. edge: seen to stop, with open space past it. unseen: not looked at yet. */
export type EndKind = 'corner' | 'edge' | 'unseen';
export interface FoundOpening {
  from: number;
  to: number;
  bottom: number;
  top: number;
}
export interface FoundWall {
  a: [number, number];
  b: [number, number];
  /** Into the room, x and z. */
  n: [number, number];
  ends: [EndKind, EndKind];
  top: number;
  openings: FoundOpening[];
  /** Share of its length that was seen as wall. */
  seen: number;
  /** How far the spots on it stray from flat, rms. */
  rough: number;
  /** Put where someone pointed, not where the finder guessed. */
  pinned?: boolean;
}
/** A spot on a real wall someone pointed at, and which way that wall faces (into the room, x and z). */
export interface WallPin {
  x: number;
  z: number;
  nx: number;
  nz: number;
}
export interface Found {
  walls: FoundWall[];
  ceiling: number | null;
  spots: number;
}

interface Voxel {
  x: number;
  y: number;
  z: number;
  nx: number;
  nz: number;
  w: number;
  views: number;
  last: number;
}

const CELL = 0.05;
const NEAR = 0.35;
/** Past this the sensor is too rough to place a wall by. */
const FAR = 6;
const ALONG = 0.1;
/** Upright spots at least this high make something a wall, not furniture. */
const HIGH = 1.85;
const RAYS_A_VIEW = 500;
const MAX_RAYS = 120_000;

export class WallFinder {
  private readonly cells = new Map<number, Voxel>();
  private readonly ceilings = new Float64Array(200);
  /** Sight lines, eye to surface: what they pass through is open. */
  private readonly rays = new Float32Array(MAX_RAYS * 6);
  private rayCount = 0;
  private views = 0;
  private readonly pins: WallPin[] = [];

  /** The wall facing this way through this spot is here, whatever stands in front of it. A newer pin on the same wall replaces an older one. */
  pin(p: WallPin): void {
    const same = this.pins.findIndex((q) => q.nx * p.nx + q.nz * p.nz > 0.9 && Math.abs((p.x - q.x) * p.nx + (p.z - q.z) * p.nz) < 0.5);
    if (same >= 0) this.pins.splice(same, 1);
    this.pins.push(p);
  }

  add(v: DepthView): void {
    this.views++;
    const { width: w, height: h, depth, projection: p, pose: m } = v;
    const pts = new Float32Array(w * h * 3);
    for (let r = 0; r < h; r++)
      for (let c = 0; c < w; c++) {
        const i = r * w + c, d = depth[i]!;
        if (!(d > NEAR && d < FAR)) continue;
        const nx = ((c + 0.5) / w) * 2 - 1, ny = 1 - ((r + 0.5) / h) * 2;
        const x = (d * (nx + p[8]!)) / p[0]!, y = (d * (ny + p[9]!)) / p[5]!, z = -d;
        pts[i * 3] = m[0]! * x + m[4]! * y + m[8]! * z + m[12]!;
        pts[i * 3 + 1] = m[1]! * x + m[5]! * y + m[9]! * z + m[13]!;
        pts[i * 3 + 2] = m[2]! * x + m[6]! * y + m[10]! * z + m[14]!;
      }
    const step = Math.max(1, Math.round(w / 80)), gap = Math.max(2, Math.round(w / 53));
    const eye = [m[12]!, m[13]!, m[14]!];
    const every = Math.max(1, Math.floor((w * h) / step / step / RAYS_A_VIEW));
    let k = 0;
    for (let r = gap; r < h - gap; r += step)
      for (let c = gap; c < w - gap; c += step) {
        const i = r * w + c, d = depth[i]!;
        if (!(d > NEAR && d < FAR)) continue;
        const x = pts[i * 3]!, y = pts[i * 3 + 1]!, z = pts[i * 3 + 2]!;
        if (k++ % every === 0) this.rays.set([eye[0]!, eye[1]!, eye[2]!, x, y, z], (this.rayCount++ % MAX_RAYS) * 6);
        const L = i - gap, R = i + gap, U = i - gap * w, D = i + gap * w;
        const lim = 0.06 * d + 0.03;
        // At the edge of something the sensor blends near and far: neither is really there.
        let bad = false;
        for (const q of [L, R, U, D]) if (!(depth[q]! > NEAR) || Math.abs(depth[q]! - d) > lim * 3) bad = true;
        if (bad || Math.abs(depth[L]! + depth[R]! - 2 * d) > lim || Math.abs(depth[U]! + depth[D]! - 2 * d) > lim) continue;
        const ax = pts[R * 3]! - pts[L * 3]!, ay = pts[R * 3 + 1]! - pts[L * 3 + 1]!, az = pts[R * 3 + 2]! - pts[L * 3 + 2]!;
        const bx = pts[U * 3]! - pts[D * 3]!, by = pts[U * 3 + 1]! - pts[D * 3 + 1]!, bz = pts[U * 3 + 2]! - pts[D * 3 + 2]!;
        let nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;
        const l = Math.hypot(nx, ny, nz);
        if (l < 1e-9) continue;
        const toEye = nx * (eye[0]! - x) + ny * (eye[1]! - y) + nz * (eye[2]! - z) > 0 ? 1 / l : -1 / l;
        nx *= toEye; ny *= toEye; nz *= toEye;
        const sight = (nx * (eye[0]! - x) + ny * (eye[1]! - y) + nz * (eye[2]! - z)) / Math.hypot(eye[0]! - x, eye[1]! - y, eye[2]! - z);
        if (sight < 0.2) continue;
        const weight = sight / (0.3 + d * d);
        if (ny < -0.9 && y > 1.8 && y < 5) this.ceilings[Math.floor(y / 0.025)]! += weight;
        if (Math.abs(ny) > 0.25 || y < 0.15) continue;
        const f = Math.hypot(nx, nz);
        const key = ((Math.round(x / CELL) + 1024) * 2048 + (Math.round(z / CELL) + 1024)) * 128 + Math.max(0, Math.min(127, Math.round(y / CELL)));
        const cell = this.cells.get(key);
        if (!cell) this.cells.set(key, { x: x * weight, y: y * weight, z: z * weight, nx: (nx / f) * weight, nz: (nz / f) * weight, w: weight, views: 1, last: this.views });
        else {
          cell.x += x * weight; cell.y += y * weight; cell.z += z * weight;
          cell.nx += (nx / f) * weight; cell.nz += (nz / f) * weight; cell.w += weight;
          if (cell.last !== this.views) { cell.views++; cell.last = this.views; }
        }
      }
  }

  private ceiling(): number | null {
    let best = 0, at = 0, all = 0;
    for (let i = 1; i < 199; i++) {
      const s = this.ceilings[i - 1]! + this.ceilings[i]! + this.ceilings[i + 1]!;
      all += this.ceilings[i]!;
      if (s > best) { best = s; at = i; }
    }
    if (all < 2) return null;
    const c = this.ceilings;
    return ((c[at - 1]! * (at - 0.5) + c[at]! * (at + 0.5) + c[at + 1]! * (at + 1.5)) / best) * 0.025;
  }

  find(): Found {
    const spots: { x: number; y: number; z: number; a: number; w: number }[] = [];
    for (const v of this.cells.values()) {
      // Seen once, it may be noise.
      if (v.views < 2) continue;
      spots.push({ x: v.x / v.w, y: v.y / v.w, z: v.z / v.w, a: Math.atan2(v.nz, v.nx), w: Math.min(1, v.w) });
    }
    const ceiling = this.ceiling();
    if (spots.length < 60) return { walls: [], ceiling, spots: spots.length };
    const TAU = Math.PI * 2, BINS = 180;
    const hist = new Float64Array(BINS);
    const count = (left: typeof spots) => {
      hist.fill(0);
      for (const s of left) if (s.y > 0.6) hist[((Math.round((s.a / TAU) * BINS) % BINS) + BINS) % BINS]! += s.w;
    };
    // Which way the house runs: the quarter-turn family of directions most of it faces.
    count(spots);
    let axis = 0, most = -1;
    for (let i = 0; i < BINS / 4; i++) {
      let s = 0;
      for (let q = 0; q < 4; q++) for (let k = -2; k <= 2; k++) s += hist[(i + (q * BINS) / 4 + k + BINS) % BINS]! * (3 - Math.abs(k));
      if (s > most) { most = s; axis = i; }
    }
    // Then exactly, from every spot near it.
    axis = (axis / BINS) * TAU;
    for (let pass = 0; pass < 3; pass++) {
      let sin = 0, cos = 0;
      for (const s of spots) {
        const off = Math.atan2(Math.sin(4 * (s.a - axis)), Math.cos(4 * (s.a - axis))) / 4;
        if (Math.abs(off) > 0.2) continue;
        sin += Math.sin(4 * off) * s.w; cos += Math.cos(4 * off) * s.w;
      }
      axis += Math.atan2(sin, cos) / 4;
    }

    const found: (FoundWall & { off: number; ux: number; uz: number; t0: number; t1: number })[] = [];
    let left = spots;
    const high = Math.min(HIGH, (ceiling ?? 2.4) - 0.45);
    const used = new Set<WallPin>();
    const take = (dir: number, tol: number) => {
      const nx = Math.cos(dir), nz = Math.sin(dir), ux = -nz, uz = nx;
      let mine = left.filter((s) => Math.abs(Math.atan2(Math.sin(s.a - dir), Math.cos(s.a - dir))) < tol);
      // Pinned walls first, along the house's lines: everything standing up to 30 cm in front belongs to them.
      for (const p of this.pins) {
        if (used.has(p)) continue;
        if (Math.abs(Math.atan2(Math.sin(Math.atan2(p.nz, p.nx) - dir), Math.cos(Math.atan2(p.nz, p.nx) - dir))) > 0.35) continue;
        used.add(p);
        const off = p.x * nx + p.z * nz;
        const on = mine.filter((s) => { const e = s.x * nx + s.z * nz - off; return e > -0.1 && e < 0.3; });
        const gone = new Set(on);
        mine = mine.filter((s) => !gone.has(s));
        left = left.filter((s) => !gone.has(s));
        let walls = this.runs(on, nx, nz, ux, uz, off, high, ceiling);
        // The run through the pin, or failing that a short piece of wall at it.
        const at = p.x * ux + p.z * uz;
        walls = walls.filter((w) => at > w.t0 - 0.6 && at < w.t1 + 0.6);
        if (!walls.length) {
          const t0 = at - 0.5, t1 = at + 0.5;
          walls = [{ a: [nx * off + ux * t0, nz * off + uz * t0], b: [nx * off + ux * t1, nz * off + uz * t1], n: [nx, nz], ends: ['unseen', 'unseen'], top: ceiling ?? 2.4, openings: [], seen: 1, rough: 0, off, ux, uz, t0, t1 }];
        }
        for (const w of walls) found.push({ ...w, pinned: true });
      }
      for (let guard = 0; guard < 14 && mine.length > 40; guard++) {
        // The most crowded line facing this way, counting only what stands high enough to be wall.
        const lines = new Map<number, number>();
        for (const s of mine) {
          if (s.y < 1.2) continue;
          const o = Math.round((s.x * nx + s.z * nz) / 0.03);
          lines.set(o, (lines.get(o) ?? 0) + s.w);
        }
        let best = 0, at = 0;
        for (const o of lines.keys()) {
          let s = 0;
          for (let k = -2; k <= 2; k++) s += lines.get(o + k) ?? 0;
          if (s > best) { best = s; at = o; }
        }
        if (best < 6) break;
        let off = at * 0.03;
        for (let pass = 0; pass < 3; pass++) {
          let sum = 0, w = 0;
          for (const s of mine) { const e = s.x * nx + s.z * nz - off; if (Math.abs(e) < 0.08 && s.y > 0.9) { sum += e * s.w; w += s.w; } }
          if (w) off += sum / w;
        }
        const on = mine.filter((s) => Math.abs(s.x * nx + s.z * nz - off) < 0.1);
        mine = mine.filter((s) => Math.abs(s.x * nx + s.z * nz - off) >= 0.1);
        for (const w of this.runs(on, nx, nz, ux, uz, off, high, ceiling)) found.push(w);
        const gone = new Set(on);
        left = left.filter((s) => !gone.has(s));
      }
    };
    for (let q = 0; q < 4; q++) take(axis + (q * Math.PI) / 2, 0.3);
    // Walls at an angle to the rest.
    for (let g = 0; g < 4; g++) {
      count(left);
      let best = 0, at = 0;
      for (let i = 0; i < BINS; i++) { const s = hist[i]! + hist[(i + 1) % BINS]! + hist[(i + BINS - 1) % BINS]!; if (s > best) { best = s; at = i; } }
      if (best < 40) break;
      const n0 = left.length;
      take((at / BINS) * TAU, 0.15);
      if (left.length === n0) break;
    }
    // A pin on a wall at its own angle, not along the house's lines.
    for (const p of this.pins) if (!used.has(p)) take(Math.atan2(p.nz, p.nx), 0.15);
    const kept = this.settle(found);
    this.meet(kept);
    // Again once carried to its corners: what is left of a wall between its openings has to be some wall.
    const solid = (w: (typeof kept)[number]) => w.t1 - w.t0 - w.openings.reduce((n, k) => n + k.to - k.from, 0);
    return { walls: kept.filter((w) => w.t1 - w.t0 > (w.ends[0] === 'corner' && w.ends[1] === 'corner' ? 0.25 : 0.6) && (!w.openings.length || solid(w) >= 0.9)).map(({ off: _o, ux: _x, uz: _z, t0: _a, t1: _b, ...w }) => w), ceiling, spots: spots.length };
  }

  /** One line's spots, split where there is room between them. A gap that was looked through is an opening. */
  private runs(on: { x: number; y: number; z: number; w: number }[], nx: number, nz: number, ux: number, uz: number, off: number, high: number, ceiling: number | null) {
    const cols = new Map<number, { n: number; hi: number; lo: number; tall: number }>();
    let err = 0, ew = 0;
    for (const s of on) {
      const c = Math.floor((s.x * ux + s.z * uz) / ALONG);
      const e = cols.get(c) ?? { n: 0, hi: 0, lo: 9, tall: 0 };
      e.n++; e.hi = Math.max(e.hi, s.y); e.lo = Math.min(e.lo, s.y);
      if (s.y > high) e.tall++;
      cols.set(c, e);
      const d = s.x * nx + s.z * nz - off;
      err += d * d * s.w; ew += s.w;
    }
    const solid = [...cols].filter(([, e]) => e.n >= 4 || e.tall >= 1).map(([c]) => c).sort((a, b) => a - b);
    if (!solid.length) return [];
    const first = solid[0]!, last = solid.at(-1)!;
    // Looked through, by place along the wall and height: 20 cm up at a time.
    const ROWS = 14, W = last - first + 1 + 20, open = new Uint16Array(W * ROWS), hit = new Uint16Array(W * ROWS);
    const R = Math.min(this.rayCount, MAX_RAYS);
    for (let i = 0; i < R; i++) {
      const j = i * 6, r = this.rays;
      const d0 = r[j]! * nx + r[j + 2]! * nz - off, d1 = r[j + 3]! * nx + r[j + 5]! * nz - off;
      if (d0 < 0.1 || d1 > -0.35) continue;
      const t = d0 / (d0 - d1), y = r[j + 1]! + (r[j + 4]! - r[j + 1]!) * t;
      if (y < 0 || y >= ROWS * 0.2) continue;
      const c = Math.floor(((r[j]! + (r[j + 3]! - r[j]!) * t) * ux + (r[j + 2]! + (r[j + 5]! - r[j + 2]!) * t) * uz) / ALONG) - first + 10;
      if (c >= 0 && c < W) open[c * ROWS + Math.floor(y / 0.2)]!++;
    }
    for (const s of on) {
      const c = Math.floor((s.x * ux + s.z * uz) / ALONG) - first + 10, y = Math.floor(s.y / 0.2);
      if (y >= 0 && y < ROWS) hit[c * ROWS + y]!++;
    }
    const through = (c: number, y0: number, y1: number) => {
      let n = 0, rows = 0;
      for (let y = Math.floor(y0 / 0.2); y < Math.floor(y1 / 0.2); y++) {
        rows++;
        const k = (c - first + 10) * ROWS + y;
        let o = 0, h = 0;
        for (const q of [-ROWS, 0, ROWS]) { o += open[k + q] ?? 0; h += hit[k + q] ?? 0; }
        if (o >= 2 && o > h) n++;
      }
      return rows ? n / rows : 0;
    };
    /** Seen as surface there (around this column, this 20 cm row) more than seen through. */
    const solidRow = (c: number, y: number) => {
      const k = (c - first + 10) * ROWS + y;
      let o = 0, h = 0;
      for (const q of [-ROWS, 0, ROWS]) { o += open[k + q] ?? 0; h += hit[k + q] ?? 0; }
      return h >= 2 && h > o;
    };
    const out: (FoundWall & { off: number; ux: number; uz: number; t0: number; t1: number })[] = [];
    const rough = Math.sqrt(err / (ew || 1));
    const push = (cells: number[]) => {
      const c0 = cells[0]!, c1 = cells.at(-1)!;
      let tall = 0;
      const tops: number[] = [];
      for (const c of cells) { const e = cols.get(c)!; if (e.tall) tall++; tops.push(e.hi); }
      const t0 = c0 * ALONG, t1 = (c1 + 1) * ALONG;
      // A wall reaches up near the ceiling along a good part of it; a cabinet or a sofa back does not.
      if (tall < 3 || tall / cells.length < 0.3) return;
      const openings: FoundOpening[] = [];
      let from: number | null = null;
      const shut = (to: number) => {
        if (from === null) return;
        const width = (to - from) * ALONG;
        if (width >= 0.55 && width <= 3.7) {
          const mid = Math.floor((from + to) / 2);
          let bottom = 0, top = ROWS * 0.2;
          for (let y = 5; y < ROWS; y++) if (through(mid, y * 0.2, y * 0.2 + 0.21) === 0) { top = y * 0.2; break; }
          // Down to the floor unless something solid was seen under it: the lowest rows are seldom looked through
          // (furniture, the angle), and a doorway read as a window 20 cm up is wrong far more often than a low sill.
          for (let y = 4; y >= 0; y--) if (solidRow(mid, y)) { bottom = (y + 1) * 0.2; break; }
          openings.push({ from: from * ALONG - t0, to: to * ALONG - t0, bottom, top });
        }
        from = null;
      };
      for (let c = c0; c <= c1; c++) {
        if (through(c, 0.8, 1.6) >= 0.75) from ??= c;
        else shut(c);
      }
      shut(c1 + 1);
      // Mostly gap is not a wall: an open door standing in the room, or a shelf, strung out along a line.
      const wide = openings.reduce((n, k) => n + k.to - k.from, 0);
      if ((t1 - t0) - wide < 0.9) return;
      // The grid above finds an opening to the nearest 10 cm across and 20 cm up. Its edges come from the sight lines'
      // own end points, which are the depth as measured (the spots leave out the blur at every edge): the last ones
      // on the wall beside it are the jambs, the lowest on the wall over it the head.
      for (const k of openings) {
        const lo = t0 + k.from, hi = t0 + k.to, mid = (lo + hi) / 2;
        const cnt = new Map<number, number>(), over: number[] = [];
        for (let i = 0; i < R; i++) {
          const j = i * 6, r = this.rays, x = r[j + 3]!, y = r[j + 4]!, z = r[j + 5]!;
          if (Math.abs(x * nx + z * nz - off) > 0.05) continue;
          const t = x * ux + z * uz;
          if (t < lo - 0.3 || t > hi + 0.3) continue;
          if (y > 0.4 && y < Math.min(k.top, 1.9)) { const q = Math.round(t / 0.02); cnt.set(q, (cnt.get(q) ?? 0) + 1); }
          else if (y > 1.6 && y < k.top + 0.4) over.push(t, y);
        }
        // Wall there: a 2 cm column hit at least twice.
        let l: number | null = null, rr: number | null = null;
        for (const [q, n] of cnt) {
          if (n < 2) continue;
          const t = q * 0.02;
          if (t < mid && (l === null || t > l)) l = t;
          if (t > mid && (rr === null || t < rr)) rr = t;
        }
        if (l !== null && Math.abs(l + 0.01 - lo) < 0.3) k.from = l + 0.01 - t0;
        if (rr !== null && Math.abs(rr - 0.01 - hi) < 0.3) k.to = rr - 0.01 - t0;
        const tops: number[] = [];
        for (let i = 0; i < over.length; i += 2) if (over[i]! > t0 + k.from + 0.05 && over[i]! < t0 + k.to - 0.05) tops.push(over[i + 1]!);
        if (tops.length >= 3) { tops.sort((p, q) => p - q); const e = tops[Math.floor(tops.length * 0.1)]!; if (Math.abs(e - k.top) < 0.3) k.top = e; }
      }
      const at = (t: number): [number, number] => [nx * off + ux * t, nz * off + uz * t];
      const past = (c: number) => (through(c, 0.8, 1.8) >= 0.5 ? 'edge' : 'unseen') as EndKind;
      out.push({ a: at(t0), b: at(t1), n: [nx, nz], ends: [past(c0 - 2), past(c1 + 2)], top: ceiling ?? Math.max(...tops), openings,
        seen: cells.length / (c1 - c0 + 1), rough, off, ux, uz, t0, t1 });
    };
    let run: number[] = [];
    for (const c of solid) {
      const prev = run.at(-1);
      if (prev !== undefined && c - prev > 4) {
        // Wall goes on past a gap when it was looked through under a header, or is short enough to be something in the way.
        let seen = 0;
        for (let q = prev + 1; q < c; q++) if (through(q, 0.8, 1.6) >= 0.5) seen++;
        const gap = (c - prev) * ALONG;
        if (!(gap <= 1.2 || (gap <= 3.7 && seen / (c - prev - 1) > 0.6))) { push(run); run = []; }
      }
      run.push(c);
    }
    if (run.length) push(run);
    return out;
  }

  /**
   * The same wall is often read twice, a little in front of itself or a few degrees round: the better seen one
   * stays. Two facing the same way along the same stretch cannot both be there: one would hide the other.
   */
  private settle<W extends { n: [number, number]; off: number; ux: number; uz: number; t0: number; t1: number; seen: number; rough: number; pinned?: boolean }>(walls: W[]): W[] {
    const weight = (w: W) => (w.t1 - w.t0) * w.seen + (w.pinned ? 1000 : 0);
    const kept: W[] = [];
    for (const w of [...walls].sort((a, b) => weight(b) - weight(a))) {
      const at = (t: number) => [w.n[0] * w.off + w.ux * t, w.n[1] * w.off + w.uz * t] as const;
      const len = w.t1 - w.t0;
      const again = kept.some((k) => {
        const turn = w.n[0] * k.n[0] + w.n[1] * k.n[1];
        if (turn < 0.75) return false;
        // How much of it lies along the other, close to it.
        let on = 0;
        for (let i = 0; i < 10; i++) {
          const [x, z] = at(w.t0 + (len * (i + 0.5)) / 10);
          const d = x * k.n[0] + z * k.n[1] - k.off, t = x * k.ux + z * k.uz;
          if (Math.abs(d) < (turn > 0.97 ? 1.1 : 0.4) && t > k.t0 - 0.05 && t < k.t1 + 0.05) on++;
        }
        return on >= 4;
      });
      const crooked = !kept.some((k) => { const c = Math.abs(w.n[0] * k.n[0] + w.n[1] * k.n[1]); return c > 0.985 || c < 0.17; });
      if (again || (kept.length > 1 && crooked && len < 1)) continue;
      kept.push(w);
    }
    return kept;
  }

  /** Carry each wall to the ones it meets: that is where its corners are, whatever stands in front of them. */
  private meet(walls: { a: [number, number]; b: [number, number]; n: [number, number]; ends: [EndKind, EndKind]; openings: FoundOpening[]; off: number; ux: number; uz: number; t0: number; t1: number }[]): void {
    const reach = 0.7, was = walls.map((w) => [w.t0, w.t1] as const);
    walls.forEach((w, i) => {
      for (const end of [0, 1] as const) {
        const t = was[i]![end];
        let best: number | null = null;
        walls.forEach((o, j) => {
          const cross = w.ux * o.uz - w.uz * o.ux;
          if (i === j || Math.abs(cross) < 0.4) return;
          // Where the lines cross, along each.
          const px = o.n[0] * o.off - w.n[0] * w.off, pz = o.n[1] * o.off - w.n[1] * w.off;
          const tw = (px * o.uz - pz * o.ux) / cross, to = (px * w.uz - pz * w.ux) / cross;
          const d = Math.abs(tw - t);
          if (d > reach || to < was[j]![0] - reach || to > was[j]![1] + reach) return;
          if (best === null || d < Math.abs(best - t)) best = tw;
        });
        if (best === null) continue;
        if (end === 0) {
          // Openings are measured from the start: when the start moves to the corner, they keep their place.
          for (const k of w.openings) { k.from += w.t0 - best; k.to += w.t0 - best; }
          w.t0 = best;
        } else w.t1 = best;
        w.ends[end] = 'corner';
      }
      w.a = [w.n[0] * w.off + w.ux * w.t0, w.n[1] * w.off + w.uz * w.t0];
      w.b = [w.n[0] * w.off + w.ux * w.t1, w.n[1] * w.off + w.uz * w.t1];
    });
  }
}
