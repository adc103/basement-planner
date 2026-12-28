/**
 * Works out everything the headset draws where a hidden object stood, from the
 * photo scan alone and without an image model: which scan points are the object,
 * the pixels to replace (its own shape, not the box), and the floor, wall or
 * furniture top it covered, rebuilt from the same surface around it.
 *
 * Runs in the scan's worker. All positions are plan-space meters, y up.
 */
import type { DecodedSplats } from './hyperscapeSpz.js';
import { FLOATS_PER_SPLAT } from './cutSplatData.js';
import { boxObject, CELL, findObject, WALL_SKIN, type FoundObject, type HintBox, type ScanPoints } from './hidden-object.js';
import { findWalls, type ScanWall } from './scan-walls.js';
import { addSh, shBasis } from './shBake.js';
import { fillSurface, type FillImage } from './surface-fill.js';

export interface HideTarget extends HintBox { id: string; /** Walls the plan has here, in plan-space meters, facing the box. */ walls: ScanWall[] }
type V3 = [number, number, number];
/** A flat picture laid on the floor, a wall or a furniture top. Row 0 is at -v. */
export interface SurfacePicture { origin: V3; u: V3; v: V3; span: number; size: number; rgba: Uint8Array }
export interface HideFill {
  id: string;
  pictures: SurfacePicture[];
  /** Triangles covering the object, each a little tighter than the one before, so the edge can fade. */
  masks: Float32Array[];
  /** Triangles of the rebuilt surfaces: nothing behind them shows. */
  block: Float32Array;
  /** The rebuilt surfaces' average colour (sRGB 0..1), for gaps in the scan. */
  mean: V3;
}
export interface HideResult {
  /** Floor, walls and what lies behind them: drawn first. FLOATS_PER_SPLAT a splat, in the capture's frame. */
  under: Float32Array;
  /** Everything else that stays. */
  over: Float32Array;
  fills: HideFill[];
}

const N = 512, T = 4, MASKS = 3;
const RADIUS = 8, UNDER_CAP = 50_000, OVER_CAP = 90_000;
/** How far the object's shadow is lifted, and how far the new surface reaches before it has faded into the scan. */
const SHADOW = { floor: 0.42, wall: 0.26, top: 0.2 }, EDGE = { floor: 0.5, wall: 0.3, top: 0.2 }, HOLE = { floor: 0.2, wall: 0.09, top: 0.07 };
type Kind = 'floor' | 'wall' | 'top';
interface Surface { kind: Kind; o: V3; u: V3; v: V3; n: V3; span: number; /** Meters from the object. */ near: Float32Array; /** Meters from other things. */ crowd: Float32Array; hole: Uint8Array; off: Uint8Array }

const dot = (a: readonly number[], b: readonly number[]) => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
const clamp = (v: number) => Math.max(0, Math.min(1, v));

/** Distance in pixels to the nearest marked one. */
function reach(mark: ArrayLike<number>): Float32Array {
  const d = Float32Array.from(mark, (v) => (v ? 0 : 1e4));
  const step = (i: number, j: number, c: number) => { if (d[j]! + c < d[i]!) d[i] = d[j]! + c; };
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const i = y * N + x;
    if (x) step(i, i - 1, 1);
    if (y) { step(i, i - N, 1); if (x) step(i, i - N - 1, 1.414); if (x < N - 1) step(i, i - N + 1, 1.414); }
  }
  for (let y = N - 1; y >= 0; y--) for (let x = N - 1; x >= 0; x--) {
    const i = y * N + x;
    if (x < N - 1) step(i, i + 1, 1);
    if (y < N - 1) { step(i, i + N, 1); if (x < N - 1) step(i, i + N + 1, 1.414); if (x) step(i, i + N - 1, 1.414); }
  }
  return d;
}
/** Marked pixels with gaps up to 2r wide closed, and anything they enclose. */
function solid(mark: Uint8Array, r: number): Uint8Array {
  const wide = reach(mark), shut = reach(wide.map((d) => (d < r ? 0 : 1))), line = Uint8Array.from(shut, (d, i) => (d >= r || wide[i] === 0 ? 1 : 0));
  const out = new Uint8Array(N * N), stack: number[] = [];
  for (let k = 0; k < N; k++) stack.push(k, (N - 1) * N + k, k * N, k * N + N - 1);
  while (stack.length) {
    const i = stack.pop()!, x = i % N;
    if (out[i] || line[i]) continue;
    out[i] = 1;
    if (x) stack.push(i - 1);
    if (x < N - 1) stack.push(i + 1);
    if (i >= N) stack.push(i - N);
    if (i < N * N - N) stack.push(i + N);
  }
  return out.map((v) => 1 - v);
}
/** Straight edges for a shape that nearly has them (most furniture tops): its outline pulled tight around it. */
function squared(mark: Uint8Array): Uint8Array {
  const ends: [number, number][] = [];
  let count = 0;
  for (let y = 0; y < N; y++) {
    let a = -1, b = -1;
    for (let x = 0; x < N; x++) if (mark[y * N + x]) { if (a < 0) a = x; b = x; count++; }
    if (a >= 0) ends.push([a, y], [b + 1, y], [a, y + 1], [b + 1, y + 1]);
  }
  ends.sort((p, q) => p[0] - q[0] || p[1] - q[1]);
  const half = (list: [number, number][]) => {
    const h: [number, number][] = [];
    for (const p of list) {
      while (h.length > 1 && (h.at(-1)![0] - h.at(-2)![0]) * (p[1] - h.at(-2)![1]) - (h.at(-1)![1] - h.at(-2)![1]) * (p[0] - h.at(-2)![0]) <= 0) h.pop();
      h.push(p);
    }
    return h.slice(0, -1);
  };
  const hull = [...half(ends), ...half(ends.slice().reverse())], out = new Uint8Array(N * N);
  if (hull.length < 3) return mark;
  let area = 0;
  for (let i = 0; i < N * N; i++) {
    const x = (i % N) + 0.5, y = ((i / N) | 0) + 0.5;
    if (hull.every((a, k) => { const b = hull[(k + 1) % hull.length]!; return (b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0]) >= 0; })) { out[i] = 1; area++; }
  }
  return count > 0.72 * area ? out : mark;
}
const pointOn = (f: Surface, i: number, lift = 0): V3 => {
  const a = (((i % N) + 0.5 - N / 2) * f.span) / N, b = ((((i / N) | 0) + 0.5 - N / 2) * f.span) / N;
  return [0, 1, 2].map((k) => f.o[k]! + f.u[k]! * a + f.v[k]! * b + f.n[k]! * lift) as V3;
};
/** The pixel in front of a point, or -1, and the point's height off the surface. */
function look(f: Surface, x: number, y: number, z: number): { i: number; d: number } {
  const q = [x - f.o[0], y - f.o[1], z - f.o[2]], a = Math.floor((dot(q, f.u) / f.span) * N + N / 2), b = Math.floor((dot(q, f.v) / f.span) * N + N / 2);
  return { i: a >= 0 && b >= 0 && a < N && b < N ? b * N + a : -1, d: dot(q, f.n) };
}

/** The scan near the hidden areas, in plan space. */
class Points implements ScanPoints {
  readonly count: number;
  readonly at: Float32Array;
  readonly opacity: Float32Array;
  readonly size: Float32Array;
  readonly facing: Float32Array;
  readonly axes: Float32Array;
  /** 3x3 rows: each of the splat's own axes in plan space. */
  readonly turn: Float32Array;
  constructor(readonly s: DecodedSplats, readonly m: number[], readonly index: Int32Array) {
    const n = (this.count = index.length);
    this.at = new Float32Array(n * 3); this.opacity = new Float32Array(n); this.size = new Float32Array(n);
    this.facing = new Float32Array(n * 3); this.axes = new Float32Array(n * 6); this.turn = new Float32Array(n * 9);
    for (let k = 0; k < n; k++) {
      const i = index[k]!, c = i * 3, X = s.centers[c]!, Y = s.centers[c + 1]!, Z = s.centers[c + 2]!;
      for (let a = 0; a < 3; a++) this.at[k * 3 + a] = m[a]! * X + m[4 + a]! * Y + m[8 + a]! * Z + m[12 + a]!;
      const x = s.quats[i * 4]!, y = s.quats[i * 4 + 1]!, z = s.quats[i * 4 + 2]!, w = s.quats[i * 4 + 3]!;
      const axis = [
        [1 - 2 * (y * y + z * z), 2 * (x * y + w * z), 2 * (x * z - w * y)],
        [2 * (x * y - w * z), 1 - 2 * (x * x + z * z), 2 * (y * z + w * x)],
        [2 * (x * z + w * y), 2 * (y * z - w * x), 1 - 2 * (x * x + y * y)],
      ];
      for (let e = 0; e < 3; e++) for (let a = 0; a < 3; a++) this.turn[k * 9 + e * 3 + a] = m[a]! * axis[e]![0]! + m[4 + a]! * axis[e]![1]! + m[8 + a]! * axis[e]![2]!;
      const scale = [s.scales[c]!, s.scales[c + 1]!, s.scales[c + 2]!], by = [0, 1, 2].sort((a, b) => scale[b]! - scale[a]!);
      this.opacity[k] = s.opacity[i]!;
      this.size[k] = scale[by[0]!]!;
      if (scale[by[2]!]! > 0.35 * scale[by[1]!]!) continue;
      for (let a = 0; a < 3; a++) {
        this.facing[k * 3 + a] = this.turn[k * 9 + by[2]! * 3 + a]!;
        this.axes[k * 6 + a] = this.turn[k * 9 + by[0]! * 3 + a]! * scale[by[0]!]!;
        this.axes[k * 6 + 3 + a] = this.turn[k * 9 + by[1]! * 3 + a]! * scale[by[1]!]!;
      }
    }
  }
}

const basis = new Float64Array(15);
/** A splat's colour seen from somewhere (dx, dy, dz: from the eye to it, plan space). */
function colour(s: DecodedSplats, m: number[], i: number, dx: number, dy: number, dz: number, out: Float32Array | number[], o: number): void {
  for (let c = 0; c < 3; c++) out[o + c] = s.rgb[i * 3 + c]!;
  if (s.sh.length) {
    const l = Math.hypot(dx, dy, dz) || 1, x = dx / l, y = dy / l, z = dz / l;
    shBasis(m[0]! * x + m[1]! * y + m[2]! * z, m[4]! * x + m[5]! * y + m[6]! * z, m[8]! * x + m[9]! * y + m[10]! * z, basis);
    addSh(out, o, s.sh, [i * 9, i * 15, i * 21], basis);
  }
  for (let c = 0; c < 3; c++) out[o + c] = Math.max(0, out[o + c]!);
}

/**
 * The surface as seen from a standing eye, straightened to a flat picture. The
 * same kernel the headset draws the scan with (RayQuadratic), one ray a pixel.
 */
function picture(p: Points, f: Surface, eye: V3, keep: number[], size: number): FillImage & { score: number } {
  const rgb = new Float32Array(size * size * 3), seen = new Float32Array(size * size), step = f.span / size;
  const far = new Map(keep.map((k) => [k, Math.hypot(p.at[k * 3]! - eye[0], p.at[k * 3 + 1]! - eye[1], p.at[k * 3 + 2]! - eye[2])]));
  const height = dot([eye[0] - f.o[0], eye[1] - f.o[1], eye[2] - f.o[2]], f.n), tone = [0, 0, 0];
  // From the eye to the picture's first corner pixel.
  const start = [0, 1, 2].map((a) => f.o[a]! + (f.u[a]! + f.v[a]!) * (0.5 - size / 2) * step - eye[a]!);
  for (const k of keep.sort((a, b) => far.get(b)! - far.get(a)!)) {
    const i = p.index[k]!, d = [p.at[k * 3]! - eye[0], p.at[k * 3 + 1]! - eye[1], p.at[k * 3 + 2]! - eye[2]], dist = far.get(k)!;
    const drop = -dot(d, f.n);
    if (drop < 0.2) continue;
    const t = height / drop, a0 = dot([eye[0] + d[0]! * t - f.o[0], eye[1] + d[1]! * t - f.o[1], eye[2] + d[2]! * t - f.o[2]], f.u) / step + size / 2;
    const b0 = dot([eye[0] + d[0]! * t - f.o[0], eye[1] + d[1]! * t - f.o[1], eye[2] + d[2]! * t - f.o[2]], f.v) / step + size / 2;
    const s = p.s.scales, blur = (0.1 * dist * dist) / 313600, R = p.turn, q: number[] = [], whole: number[] = [], row: number[] = [], col: number[] = [];
    let c2 = 0, area = 0, volume = 1;
    const l = [0, 1, 2].map((e) => R[k * 9 + e * 3]! * d[0]! + R[k * 9 + e * 3 + 1]! * d[1]! + R[k * 9 + e * 3 + 2]! * d[2]!);
    for (let e = 0; e < 3; e++) {
      const own = s[i * 3 + e]!, w = Math.sqrt(own * own + blur), x = R[k * 9 + e * 3]!, y = R[k * 9 + e * 3 + 1]!, z = R[k * 9 + e * 3 + 2]!;
      q.push(l[e]! / w); c2 += q[e]! * q[e]!; volume *= w;
      area += (l[e]! * s[i * 3 + ((e + 1) % 3)]! * s[i * 3 + ((e + 2) % 3)]!) ** 2;
      whole.push((x * start[0]! + y * start[1]! + z * start[2]!) / w);
      col.push(((x * f.u[0] + y * f.u[1] + z * f.u[2]) * step) / w);
      row.push(((x * f.v[0] + y * f.v[1] + z * f.v[2]) * step) / w);
    }
    const alpha = (p.opacity[k]! * Math.sqrt(area)) / (volume * Math.sqrt(c2));
    if (alpha < 0.05 || c2 < 9) continue;
    const r = (3 * (p.size[k]! + Math.sqrt(blur)) * t * Math.min(4, dist / drop)) / step + 1;
    const xa = Math.max(0, Math.floor(a0 - r)), xb = Math.min(size - 1, Math.ceil(a0 + r)), ya = Math.max(0, Math.floor(b0 - r)), yb = Math.min(size - 1, Math.ceil(b0 + r));
    if (xa > xb || ya > yb) continue;
    colour(p.s, p.m, i, d[0]!, d[1]!, d[2]!, tone, 0);
    for (let y = ya; y <= yb; y++) for (let x = xa; x <= xb; x++) {
      const r0 = whole[0]! + col[0]! * x + row[0]! * y, r1 = whole[1]! + col[1]! * x + row[1]! * y, r2 = whole[2]! + col[2]! * x + row[2]! * y;
      const along = q[0]! * r0 + q[1]! * r1 + q[2]! * r2, off = c2 - (along * along) / (r0 * r0 + r1 * r1 + r2 * r2);
      if (off >= 9) continue;
      const w = alpha * (1 - off / 9), j = y * size + x, g = 1 - w;
      if (w < 0.004) continue;
      seen[j] = w + seen[j]! * g;
      for (let c = 0; c < 3; c++) rgb[j * 3 + c] = tone[c]! * w + rgb[j * 3 + c]! * g;
    }
  }
  const valid = new Uint8Array(size * size), scale = N / size;
  let score = 0;
  for (let j = 0; j < size * size; j++) {
    if (seen[j]! > 0.02) for (let c = 0; c < 3; c++) rgb[j * 3 + c]! /= seen[j]!;
    if (seen[j]! <= 0.45) continue;
    valid[j] = 1;
    if (f.near[Math.floor(((j / size) | 0) * scale) * N + Math.floor((j % size) * scale)]! < 1) score++;
  }
  return { width: size, height: size, rgb, valid, score };
}

/** One hidden thing: what goes, and what takes its place. */
class Hide {
  readonly surfaces: Surface[] = [];
  readonly gone: Uint8Array;
  readonly found: FoundObject;
  readonly walls: ScanWall[];
  private readonly grounded: boolean;
  private readonly lowest: number;
  constructor(private readonly p: Points, readonly target: HideTarget) {
    this.walls = findWalls(p, target, target.walls);
    this.found = findObject(p, target, this.walls) ?? boxObject(target);
    const f = this.found, [nx, , nz] = f.dims, layer = nx * nz;
    const large = this.largeOnes();
    for (const [k, hit] of large.cells) if (p.opacity[k]! > 0.5 && p.size[k]! > 0.1) for (const j of hit) if (!f.others[j]) f.cells[j] = 1;
    const own: V3[] = [], other: V3[] = [];
    let low = Infinity;
    for (let i = 0; i < f.cells.length; i++) {
      if (!f.cells[i] && !f.others[i]) continue;
      const y = (i / layer) | 0, at: V3 = [f.origin[0] + ((i % nx) + 0.5) * CELL, f.origin[1] + (y + 0.5) * CELL, f.origin[2] + ((((i % layer) / nx) | 0) + 0.5) * CELL];
      if (f.cells[i]) { own.push(at); low = Math.min(low, y); } else other.push(at);
    }
    this.lowest = low;
    this.grounded = low * CELL < 0.25;
    const mid = [0, 1, 2].map((k) => own.reduce((a, q) => a + q[k]!, 0) / Math.max(1, own.length)) as V3;
    if (own.length) {
      if (this.grounded) this.add('floor', [mid[0], 0, mid[2]], [1, 0, 0], [0, 0, 1], [0, 1, 0], own, other.filter((q) => q[1] < 0.35));
      else this.addTop(mid, own, low);
      for (const w of this.walls) {
        const off = (q: V3) => q[0] * w.nx + q[2] * w.nz - w.d, d = off(mid);
        if (own.reduce((a, q) => Math.min(a, off(q)), Infinity) > 0.35) continue;
        this.add('wall', [mid[0] - w.nx * d, mid[1], mid[2] - w.nz * d], [w.nz, 0, -w.nx], [0, -1, 0], [w.nx, 0, w.nz], own.filter((q) => off(q) < 0.6), other.filter((q) => off(q) < 0.3));
      }
    }
    this.trim();
    this.gone = this.sort(large);
  }
  /** Large flat points (a screen, a cabinet side) reach over many cells: they go where they mostly lie. */
  private largeOnes(): { cells: Map<number, number[]>; sure: Set<number> } {
    const { p, found: f } = this, [nx, ny, nz] = f.dims, layer = nx * nz, cells = new Map<number, number[]>(), sure = new Set<number>();
    let top = 0, low = Infinity;
    for (let i = 0; i < f.cells.length; i++) if (f.cells[i]) { const y = (i / layer) | 0; top = Math.max(top, y); low = Math.min(low, y); }
    const wide = f.foot.slice();
    for (let i = 0; i < layer; i++) if (f.foot[i]) for (const j of [i - 1, i + 1, i - nx, i + nx, i - nx - 1, i + nx + 1, i - nx + 1, i + nx - 1]) if (j >= 0 && j < layer) wide[j] = 1;
    for (let k = 0; k < p.count; k++) {
      const r = p.size[k]!;
      if (r < 0.05 || r > 1 || !(p.axes[k * 6] || p.axes[k * 6 + 1] || p.axes[k * 6 + 2])) continue;
      const q = [0, 1, 2].map((a) => p.at[k * 3 + a]! - f.origin[a]!);
      if (q[0]! < -1 || q[1]! < -1 || q[2]! < -1 || q[0]! > nx * CELL + 1 || q[1]! > ny * CELL + 1 || q[2]! > nz * CELL + 1) continue;
      const K = Math.min(12, Math.ceil((r * 1.3) / CELL)), hit: number[] = [];
      let all = 0, inn = 0;
      for (let a = -K; a <= K; a++) for (let b = -K; b <= K; b++) {
        const u = (a / K) * 1.3, v = (b / K) * 1.3;
        if (u * u + v * v > 1.7) continue;
        all++;
        const x = Math.floor((q[0]! + p.axes[k * 6]! * u + p.axes[k * 6 + 3]! * v) / CELL), y = Math.floor((q[1]! + p.axes[k * 6 + 1]! * u + p.axes[k * 6 + 4]! * v) / CELL), z = Math.floor((q[2]! + p.axes[k * 6 + 2]! * u + p.axes[k * 6 + 5]! * v) / CELL);
        if (x < 0 || z < 0 || x >= nx || z >= nz || y < low - 1 || y > top + 1 || !wide[z * nx + x]) continue;
        inn++;
        if (y >= 0 && y >= low && y <= top) hit.push(y * layer + z * nx + x);
      }
      if (inn > 0.8 * all) sure.add(k);
      if (inn > 0.45 * all) cells.set(k, hit);
    }
    return { cells, sure };
  }
  private add(kind: Kind, o: V3, u: V3, v: V3, n: V3, own: V3[], other: V3[], only?: V3[]): void {
    if (!own.length) return;
    const rel = (q: V3) => { const e = [q[0] - o[0], q[1] - o[1], q[2] - o[2]]; return [dot(e, u), dot(e, v)] as const; };
    let radius = 0;
    for (const q of own) radius = Math.max(radius, Math.hypot(...rel(q)));
    const span = Math.max(2, 4.2 * radius), z = N / span, h = (CELL / 2) * 1.3;
    const mark = (list: V3[]) => {
      const m = new Uint8Array(N * N);
      for (const q of list) {
        const [a, b] = rel(q);
        for (let y = Math.max(0, Math.floor((b - h) * z + N / 2)); y <= Math.min(N - 1, (b + h) * z + N / 2); y++)
          for (let x = Math.max(0, Math.floor((a - h) * z + N / 2)); x <= Math.min(N - 1, (a + h) * z + N / 2); x++) m[y * N + x] = 1;
      }
      return m;
    };
    const near = reach(solid(mark(own), (this.grounded ? 0.16 : 0.24) * z)).map((d) => d / z), crowd = reach(mark(other)).map((d) => d / z);
    const off = only ? squared(solid(mark(only), 0.1 * z)).map((d) => 1 - d) : new Uint8Array(N * N);
    this.surfaces.push({ kind, o, u, v, n, span, near, crowd, hole: new Uint8Array(N * N), off });
  }
  /** What it stood on, when that is furniture: the level top right under it. */
  private addTop(mid: V3, own: V3[], low: number): void {
    const { p, found: f } = this, [nx, , nz] = f.dims, layer = nx * nz, base = f.origin[1] + low * CELL;
    const reachOut = 8, near = new Uint8Array(layer);
    for (let i = 0; i < layer; i++) if (f.foot[i]) for (let dz = -reachOut; dz <= reachOut; dz++) for (let dx = -reachOut; dx <= reachOut; dx++) {
      const x = (i % nx) + dx, z = ((i / nx) | 0) + dz;
      if (x >= 0 && z >= 0 && x < nx && z < nz) near[z * nx + x] = 1;
    }
    // Level points just under or beside it, by height: the fullest 2 cm is the top.
    const level: { k: number; y: number; w: number }[] = [], bins = new Float32Array(16);
    for (let k = 0; k < p.count; k++) {
      const y = p.at[k * 3 + 1]! - base;
      if (y < -0.2 || y > 0.1 || p.opacity[k]! < 0.4 || Math.abs(p.facing[k * 3 + 1]!) < 0.95 || p.size[k]! > 0.5) continue;
      const x = Math.floor((p.at[k * 3]! - f.origin[0]) / CELL), z = Math.floor((p.at[k * 3 + 2]! - f.origin[2]) / CELL);
      if (x < 0 || z < 0 || x >= nx || z >= nz || !near[z * nx + x]) continue;
      const w = Math.min(0.01, p.size[k]! ** 2);
      level.push({ k, y, w });
      bins[Math.min(15, Math.floor((y + 0.2) / 0.02))]! += w;
    }
    let best = 0;
    for (let b = 1; b < 16; b++) if (bins[b]! > bins[best]!) best = b;
    if (bins[best]! < 0.02) return;
    const at = (best + 0.5) * 0.02 - 0.2, on = level.filter((l) => Math.abs(l.y - at) < 0.025), h = base + on.reduce((a, l) => a + l.y * l.w, 0) / on.reduce((a, l) => a + l.w, 0);
    // Only over the furniture itself, whose sides show just below its top. Measured along the box, which sits on it squarely.
    const c = Math.cos(this.target.yaw), sn = Math.sin(this.target.yaw), us: number[] = [], vs: number[] = [];
    const along = (x: number, z: number) => [(x - this.target.x) * c + (z - this.target.y) * sn, -(x - this.target.x) * sn + (z - this.target.y) * c] as const;
    for (let i = 0; i < layer; i++) for (let y = Math.max(0, low - 4); near[i] && y < low - 1; y++) if (f.others[y * layer + i]) {
      const [u, v] = along(f.origin[0] + ((i % nx) + 0.5) * CELL, f.origin[2] + (((i / nx) | 0) + 0.5) * CELL);
      us.push(u); vs.push(v);
      break;
    }
    if (us.length < 10) return;
    const ends = (list: number[]) => { list.sort((p, q) => p - q); return [list[Math.floor(list.length * 0.02)]! - 0.03, list[Math.floor(list.length * 0.98)]! + 0.03] as const; };
    const [u0, u1] = ends(us), [v0, v1] = ends(vs), over = (x: number, z: number) => { const [u, v] = along(x, z); return u > u0 && u < u1 && v > v0 && v < v1; };
    const cells: V3[] = [];
    const keep = (q: V3) => { if (over(q[0], q[2])) cells.push(q); };
    for (const { k } of on) {
      const K = Math.max(1, Math.ceil((0.8 * p.size[k]!) / CELL));
      for (let a = -K; a <= K; a++) for (let b = -K; b <= K; b++) if (a * a + b * b <= K * K) keep([0, 1, 2].map((e) => p.at[k * 3 + e]! + (0.8 * (p.axes[k * 6 + e]! * a + p.axes[k * 6 + 3 + e]! * b)) / K) as V3);
    }
    // The part right under it was never seen: it joins the front of the top to the back.
    for (let i = 0; i < layer; i++) if (f.foot[i]) keep([f.origin[0] + ((i % nx) + 0.5) * CELL, h, f.origin[2] + (((i / nx) | 0) + 0.5) * CELL]);
    if (cells.length < 20) return;
    this.add('top', [mid[0], h, mid[2]], [1, 0, 0], [0, 0, 1], [0, 1, 0], own, [], cells);
  }
  /** Each surface stops where another begins. */
  private trim(): void {
    for (const f of this.surfaces) for (let i = 0; i < N * N; i++) {
      if (f.near[i]! > 1.2) { f.off[i] = 1; continue; }
      const q = pointOn(f, i);
      if ((f.kind === 'wall' && q[1] < -0.05) || this.surfaces.some((o) => o !== f && o.kind === 'wall' && look(o, ...q).d < -0.05)) f.off[i] = 1;
    }
  }
  private sort(large: { cells: Map<number, number[]>; sure: Set<number> }): Uint8Array {
    const { p, found: f, surfaces, lowest } = this, [nx, ny, nz] = f.dims, layer = nx * nz, gone = new Uint8Array(p.count);
    const dist = new Float32Array(layer).fill(99), cols: number[] = [];
    for (let i = 0; i < layer; i++) if (f.foot[i]) cols.push(i);
    for (let i = 0; i < layer; i++) for (const j of cols) dist[i] = Math.min(dist[i]!, Math.hypot((j % nx) - (i % nx), ((j / nx) | 0) - ((i / nx) | 0)));
    for (let k = 0; k < p.count; k++) {
      const x = p.at[k * 3]!, y = p.at[k * 3 + 1]!, z = p.at[k * 3 + 2]!;
      const s = this.surfaceOf(x, y, z);
      if (s) {
        const l = look(s, x, y, z);
        if (l.i >= 0 && !(s.kind === 'top' && s.off[l.i]) && s.near[l.i]! < { floor: 0.3, wall: 0.2, top: 0.05 }[s.kind]) gone[k] = 1;
        continue;
      }
      if (y < 0.02 && y > -0.12) continue;
      const X = Math.floor((x - f.origin[0]) / CELL), Y = Math.floor((y - f.origin[1]) / CELL), Z = Math.floor((z - f.origin[2]) / CELL);
      const behind = surfaces.some((q) => q.kind === 'wall' && look(q, x, y, z).d < 0);
      if (behind || X < 1 || Z < 1 || X >= nx - 1 || Z >= nz - 1) continue;
      const j = Math.max(0, Y) * layer + Z * nx + X;
      if (large.cells.has(k) && (Y < 0 || Y >= ny || large.sure.has(k) || !f.others[j] || f.cells[j])) { gone[k] = 1; continue; }
      if (Y >= ny - 1 || Y < -1 || (Y < lowest - 3 && lowest > 3)) continue;
      const d = dist[Z * nx + X]! * CELL;
      if (d > 0.62 && d > p.size[k]! * 2) continue;
      let own = 0, other = 0;
      for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let e = -1; e <= 1; e++) {
        if (Y + a < 0) continue;
        const i = (Y + a) * layer + (Z + b) * nx + X + e;
        own |= f.cells[i]!; other |= f.others[i]!;
      }
      // Close by, only what clearly belongs to something else stays: a scan leaves haze in and around things.
      if (f.cells[j] || !other || (own && !f.others[j]) || (f.foot[Z * nx + X] && Y >= lowest && !f.others[j]) || (p.size[k]! > 0.2 && d < 0.32)) gone[k] = 1;
    }
    return gone;
  }
  /** The rebuilt surface a point lies on, if any. */
  surfaceOf(x: number, y: number, z: number): Surface | undefined {
    for (const f of this.surfaces) {
      if (f.kind === 'floor' ? y < 0.02 && y > -0.12 : false) return f;
      if (f.kind === 'floor') continue;
      const l = look(f, x, y, z);
      if (f.kind === 'wall' ? l.d < WALL_SKIN && l.d > -0.12 : Math.abs(l.d) < 0.03 && l.i >= 0 && !f.off[l.i]) return f;
    }
    return undefined;
  }
  behind(x: number, y: number, z: number): boolean {
    return this.surfaces.some((f) => f.kind !== 'top' && look(f, x, y, z).d < -0.04);
  }

  /** gone: 1 for this thing's own points, 2 for other hidden things'. */
  fill(gone: Uint8Array): HideFill {
    const { p } = this, pictures: SurfacePicture[] = [], mean: V3 = [0, 0, 0];
    let filledPixels = 0;
    for (const f of this.surfaces) {
      const keep: number[] = [];
      for (let k = 0; k < p.count; k++) {
        if (p.size[k]! > 0.35) continue;
        const x = p.at[k * 3]!, y = p.at[k * 3 + 1]!, z = p.at[k * 3 + 2]!, l = look(f, x, y, z);
        const thick = f.kind === 'wall' ? WALL_SKIN : 0.03;
        if (l.d > thick || l.d < -(f.kind === 'top' ? 0.03 : 0.12)) continue;
        // Its own points are out, and other hidden things' too; the ring being relit stays in.
        if (gone[k] !== 2 && (l.i >= 0 ? f.near[l.i]! > 0.02 : !gone[k])) keep.push(k);
      }
      const eyes: V3[] = f.kind === 'wall'
        ? [-1, 0, 1].map((a) => { const h = Math.max(1.5, f.span * 0.38); return [f.o[0] + f.n[0] * h + f.u[0] * a * 0.6, 1.4, f.o[2] + f.n[2] * h + f.u[2] * a * 0.6]; })
        : [0, 1, 2, 3].map((a) => { const t = (a * Math.PI) / 2 + 0.4; return [f.o[0] + 1.25 * Math.cos(t), f.o[1] + (f.kind === 'top' ? 0.8 : 1.6), f.o[2] + 1.25 * Math.sin(t)]; });
      let eye = eyes[0]!, top = -1;
      for (const e of eyes) {
        // The wall it stands against is no place to look from.
        if (f.kind !== 'wall' && this.surfaces.some((o) => o.kind === 'wall' && look(o, ...e).d < 0.1)) continue;
        const score = picture(p, f, e, keep, N / 4).score;
        if (score > top) { top = score; eye = e; }
      }
      const seen = picture(p, f, eye, keep, N);
      for (let i = 0; i < N * N; i++) {
        if (f.off[i] || (f.kind === 'wall' && (f.near[i]! > 1.1 || pointOn(f, i)[1] < 0))) seen.valid[i] = 0;
        if (f.near[i]! < HOLE[f.kind]) f.hole[i] = 1;
      }
      this.widen(f, seen);
      const out = fillSurface(seen, f.hole, { away: f.near.map((d) => d / SHADOW[f.kind]), level: f.kind === 'wall' }), rgba = new Uint8Array(N * N * 4);
      for (let i = 0; i < N * N; i++) {
        if (!f.hole[i] && seen.valid[i]) {
          // Beside other things their own shade stays.
          const w = clamp((f.crowd[i]! - 0.04) / 0.16);
          for (let c = 0; c < 3; c++) out[i * 3 + c] = out[i * 3 + c]! * w + seen.rgb[i * 3 + c]! * (1 - w);
        }
        for (let c = 0; c < 3; c++) rgba[i * 4 + c] = Math.round(clamp(out[i * 3 + c]!) * 255);
        const a = f.off[i] || (!f.hole[i] && !seen.valid[i]) ? 0 : clamp((EDGE[f.kind] + 0.04 - f.near[i]!) / 0.16);
        rgba[i * 4 + 3] = Math.round(255 * a * a * (3 - 2 * a));
        if (f.hole[i] && !f.off[i]) { filledPixels++; for (let c = 0; c < 3; c++) mean[c]! += clamp(out[i * 3 + c]!); }
      }
      pictures.push({ origin: [0, 1, 2].map((c) => f.o[c]! + f.n[c]! * 0.004) as V3, u: f.u, v: f.v, span: f.span, size: N, rgba });
    }
    const block: number[] = [];
    for (const f of this.surfaces) this.tiles(f, 0.65, 0, -0.02, block);
    return { id: this.target.id, pictures, masks: Array.from({ length: MASKS }, (_, k) => this.mask(k)), block: Float32Array.from(block), mean: mean.map((v) => v / Math.max(1, filledPixels)) as V3 };
  }
  /** Beside the object the scan often saw little: gaps and stray colours there are rebuilt too. */
  private widen(f: Surface, seen: FillImage): void {
    const pick: number[][] = [[], [], []];
    for (let i = 0; i < N * N; i += 3) if (seen.valid[i] && f.near[i]! > (f.kind === 'top' ? 0.05 : 0.35) && f.near[i]! < 0.8 && f.crowd[i]! > 0.15) for (let c = 0; c < 3; c++) pick[c]!.push(seen.rgb[i * 3 + c]!);
    const usual = pick.map((v) => v.sort((a, b) => a - b)[v.length >> 1] ?? 0.5), sum = usual[0]! + usual[1]! + usual[2]!, bad = new Uint8Array(N * N);
    const total = (i: number) => seen.rgb[i * 3]! + seen.rgb[i * 3 + 1]! + seen.rgb[i * 3 + 2]!;
    for (let i = 0; i < N * N; i++) {
      if (f.hole[i] || f.off[i] || f.near[i]! > 0.45 || f.crowd[i]! < (f.kind === 'floor' ? 0.2 : 0.03)) continue;
      let odd = 0;
      for (let c = 0; c < 3; c++) odd += Math.abs(seen.rgb[i * 3 + c]! / Math.max(0.05, total(i)) - usual[c]! / sum);
      if (!seen.valid[i] || (f.kind === 'floor' && (odd > 0.15 || total(i) < 0.25 * sum))) bad[i] = 1;
    }
    if (f.kind === 'wall') {
      // Dark bits wholly beside the object are its own leftovers. A picture frame reaches farther out.
      const dark = (i: number) => seen.valid[i] && !f.hole[i] && total(i) < 0.5 * sum, done = new Uint8Array(N * N);
      for (let i = 0; i < N * N; i++) {
        if (done[i] || !dark(i) || f.near[i]! > 0.3) continue;
        const stack = [i], all: number[] = [];
        let far = false;
        done[i] = 1;
        while (stack.length) {
          const j = stack.pop()!;
          all.push(j);
          if (f.near[j]! > 0.3) far = true;
          for (const q of [j - 1, j + 1, j - N, j + N]) if (q >= 0 && q < N * N && !done[q] && dark(q)) { done[q] = 1; stack.push(q); }
        }
        if (!far) for (const j of all) bad[j] = 1;
      }
    }
    for (let y = 3; y < N - 3; y++) for (let x = 3; x < N - 3; x++) if (bad[y * N + x]) for (let a = -3; a <= 3; a++) for (let b = -3; b <= 3; b++) if (f.near[(y + a) * N + x + b]! < 0.47) f.hole[(y + a) * N + x + b] = 1;
  }
  /** The part of a surface within `far` of the object as triangles, clear of other things. */
  private tiles(f: Surface, far: number, clear: number, lift: number, out: number[]): void {
    const step = f.span / N, n = N / T, on = new Uint8Array(n * n);
    const at = (x: number, y: number) => { const a = (x * T - N / 2) * step, b = (y * T - N / 2) * step; return [0, 1, 2].map((k) => f.o[k]! + f.u[k]! * a + f.v[k]! * b + f.n[k]! * lift); };
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      const i = (y * T + T / 2) * N + x * T + T / 2;
      if (f.near[i]! <= far && !(f.near[i]! > 0.05 && f.crowd[i]! < clear) && !(f.off[i] && f.off[Math.max(0, i - T - T * N)] && f.off[Math.min(N * N - 1, i + T + T * N)])) on[y * n + x] = 1;
    }
    joined(on, n, n, (x0, y0, x1, y1) => quad(out, at(x0, y0), at(x1, y0), at(x1, y1), at(x0, y1)));
  }
  /** Mask k (0 the widest): the object's cells grown a little, and the floor and wall around it that change. */
  private mask(k: number): Float32Array {
    const f = this.found, [nx, ny, nz] = f.dims, layer = nx * nz, H = ny + 2, on = new Uint8Array(layer * H), r = 0.084 - k * 0.03, out: number[] = [];
    for (let i = 0; i < f.cells.length; i++) if (f.cells[i]) on[i + layer] = 1;
    if (this.grounded) for (let i = 0; i < layer; i++) if (f.foot[i]) on[i] = on[i + layer] = 1;
    const is = (x: number, y: number, z: number) => x >= 0 && y >= 0 && z >= 0 && x < nx && y < H && z < nz && !!on[y * layer + z * nx + x];
    const floorY = this.grounded ? 0 : -Infinity, size = [nx, H, nz], from = [f.origin[0], f.origin[1] - CELL, f.origin[2]];
    // Each outer side, joined into the fewest rectangles, pushed out by r and reaching r past its own edges.
    for (let a = 0; a < 3; a++) {
      const u = (a + 1) % 3, v = (a + 2) % 3, nu = size[u]!, nv = size[v]!, side = new Uint8Array(nu * nv), c = [0, 0, 0];
      for (const out_ of [1, -1]) for (let s = 0; s < size[a]!; s++) {
        let any = false;
        for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
          c[a] = s; c[u] = i; c[v] = j;
          const here = is(c[0]!, c[1]!, c[2]!);
          c[a] = s + out_;
          any = !!(side[j * nu + i] = here && !is(c[0]!, c[1]!, c[2]!) ? 1 : 0) || any;
        }
        if (!any) continue;
        const flat = from[a]! + (out_ > 0 ? s + 1 : s) * CELL + out_ * r;
        // The underside on the floor shows nothing.
        if (a === 1 && out_ < 0 && Math.max(floorY, flat) <= 0.01) continue;
        joined(side, nu, nv, (i0, j0, i1, j1) => {
          const p = (i: number, j: number, gu: number, gv: number) => {
            const q = [0, 0, 0];
            q[a] = flat; q[u] = from[u]! + i * CELL + gu * r; q[v] = from[v]! + j * CELL + gv * r;
            q[1] = Math.max(floorY, q[1]!);
            return q;
          };
          quad(out, p(i0, j0, -1, -1), p(i1, j0, 1, -1), p(i1, j1, 1, 1), p(i0, j1, -1, 1));
        });
      }
    }
    for (const s of this.surfaces) this.tiles(s, s.kind === 'top' ? 0.12 - k * 0.03 : EDGE[s.kind] - k * 0.04, 0.03, 0.004 + (MASKS - 1 - k) * 0.004, out);
    return Float32Array.from(out);
  }
}
function quad(out: number[], ...c: number[][]): void {
  for (const j of [0, 1, 2, 0, 2, 3]) out.push(...c[j]!);
}
/** Covers the marked cells of a grid with few rectangles (clears `on`): as wide as they go, then as tall. */
export function joined(on: Uint8Array, w: number, h: number, put: (x0: number, y0: number, x1: number, y1: number) => void): void {
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (!on[y * w + x]) continue;
    let x1 = x + 1, y1 = y + 1;
    while (x1 < w && on[y * w + x1]) x1++;
    for (; y1 < h; y1++) {
      let full = true;
      for (let i = x; i < x1 && full; i++) full = !!on[y1 * w + i];
      if (!full) break;
    }
    for (let j = y; j < y1; j++) on.fill(0, j * w + x, j * w + x1);
    put(x, y, x1, y1);
  }
}

/** Splats around a place, by distance outside its box. */
function around(s: DecodedSplats, m: number[], targets: readonly HideTarget[], within: number): { list: number[]; gap: Map<number, number> } {
  const list: number[] = [], gap = new Map<number, number>();
  for (let i = 0; i < s.count; i++) {
    if (s.opacity[i]! < 0.035) continue;
    const c = i * 3, X = s.centers[c]!, Y = s.centers[c + 1]!, Z = s.centers[c + 2]!;
    const x = m[0]! * X + m[4]! * Y + m[8]! * Z + m[12]!, z = m[2]! * X + m[6]! * Y + m[10]! * Z + m[14]!;
    let d = Infinity;
    for (const t of targets) d = Math.min(d, Math.hypot(x - t.x, z - t.y) - Math.hypot(t.width, t.depth) / 2);
    if (d < within) { list.push(i); gap.set(i, d); }
  }
  return { list, gap };
}
/**
 * How far the scanned floor around a place is from plan height 0. The scan's floor
 * is one number for the whole house; a rug or an uneven slab is a few centimeters off.
 */
export function floorLift(p: Points, t: HintBox): number {
  const bins = new Float32Array(26);
  for (let k = 0; k < p.count; k++) {
    const y = p.at[k * 3 + 1]!;
    if (Math.abs(y) > 0.125 || p.opacity[k]! < 0.4 || Math.abs(p.facing[k * 3 + 1]!) < 0.95 || p.size[k]! > 0.5) continue;
    if (Math.hypot(p.at[k * 3]! - t.x, p.at[k * 3 + 2]! - t.y) - Math.hypot(t.width, t.depth) / 2 > 0.6) continue;
    bins[Math.floor((y + 0.13) / 0.01)]! += Math.min(0.01, p.size[k]! ** 2);
  }
  let best = -1, most = 0.05;
  for (let b = 1; b < 25; b++) { const v = bins[b - 1]! + bins[b]! + bins[b + 1]!; if (v > most) { most = v; best = b; } }
  if (best < 0) return 0;
  let sum = 0, weight = 0;
  for (let b = best - 1; b <= best + 1; b++) { sum += bins[b]! * ((b + 0.5) * 0.01 - 0.13); weight += bins[b]!; }
  return sum / weight;
}
/** Moves a fill made on its own floor to where that floor is in the plan. */
function raised(f: HideFill, lift: number): HideFill {
  const up = (a: Float32Array) => a.map((v, i) => (i % 3 === 1 ? v + lift : v));
  return { ...f, masks: f.masks.map(up), block: up(f.block), pictures: f.pictures.map((p) => ({ ...p, origin: [p.origin[0], p.origin[1] + lift, p.origin[2]] as V3 })) };
}
interface Prepared {
  /** Its floor's height in the plan; everything else about it is measured from there. */
  lift: number;
  hide: Hide; points: Points; gone: Set<number>; fill?: HideFill; beside: string }

/**
 * Builds hidden areas one at a time and keeps each, so hiding a second thing or
 * moving one does not redo the rest. toPlan is column-major and rigid.
 */
export class HideBuilder {
  private kept = new Map<string, Prepared>();
  private placed = '';
  constructor(private readonly s: DecodedSplats) {}
  /** Null when `stale` says a newer request is waiting. */
  async build(toPlan: number[], targets: readonly HideTarget[], stale: () => boolean = () => false, rest: () => Promise<void> = async () => {}): Promise<HideResult | null> {
    const placed = toPlan.join();
    if (placed !== this.placed) { this.kept.clear(); this.placed = placed; }
    const key = (t: HideTarget) => JSON.stringify([t.x, t.y, t.z, t.width, t.depth, t.height, t.yaw, t.walls]), all: Prepared[] = [];
    for (const t of targets) {
      let one = this.kept.get(key(t));
      if (!one) {
        const near = Int32Array.from(around(this.s, toPlan, [t], 2.6).list), lift = floorLift(new Points(this.s, toPlan, near), t);
        const level = toPlan.slice();
        level[13]! -= lift;
        const points = new Points(this.s, level, near), hide = new Hide(points, t);
        one = { lift, hide, points, gone: new Set(), beside: '' };
        for (let k = 0; k < points.count; k++) if (hide.gone[k]) one.gone.add(points.index[k]!);
        this.kept.set(key(t), one);
      }
      all.push(one);
      await rest();
      if (stale()) return null;
    }
    for (const [i, one] of all.entries()) {
      // What is hidden beside it must not show up in its floor or wall.
      const near = targets.filter((o, j) => j !== i && Math.hypot(o.x - targets[i]!.x, o.y - targets[i]!.y) < 4), beside = near.map(key).sort().join();
      if (!one.fill || one.beside !== beside) {
        one.beside = beside;
        one.fill = raised(one.hide.fill(Uint8Array.from(one.points.index, (s) => (one.gone.has(s) ? 1 : all.some((o) => o.gone.has(s)) ? 2 : 0))), one.lift);
        await rest();
        if (stale()) return null;
      }
      one.fill = { ...one.fill, id: targets[i]!.id };
    }
    const used = new Set(targets.map(key));
    for (const k of this.kept.keys()) if (!used.has(k) && this.kept.size > 12) this.kept.delete(k);
    return { ...this.layers(toPlan, targets, all), fills: all.map((o) => o.fill!) };
  }
  private layers(m: number[], targets: readonly HideTarget[], all: Prepared[]): Pick<HideResult, 'under' | 'over'> {
    const s = this.s, { list, gap } = around(s, m, targets, RADIUS), under: number[] = [], over: number[] = [], hides = all.map((o) => o.hide);
    const low = Math.min(...all.map((o) => o.lift));
    for (const i of list) {
      if (all.some((o) => o.gone.has(i))) continue;
      const c = i * 3, X = s.centers[c]!, Y = s.centers[c + 1]!, Z = s.centers[c + 2]!;
      const x = m[0]! * X + m[4]! * Y + m[8]! * Z + m[12]!, y = m[1]! * X + m[5]! * Y + m[9]! * Z + m[13]!, z = m[2]! * X + m[6]! * Y + m[10]! * Z + m[14]!;
      // Large sheets reach far from their centre, which is no guide to what they cover: behind everything.
      (y < low + 0.02 || Math.max(s.scales[c]!, s.scales[c + 1]!, s.scales[c + 2]!) > 0.2 || all.some((o) => o.hide.surfaceOf(x, y - o.lift, z) || o.hide.behind(x, y - o.lift, z)) ? under : over).push(i);
    }
    const eyes = targets.flatMap((t) => Array.from({ length: 8 }, (_, a) => {
      const r = Math.max(2, Math.hypot(t.width, t.depth) / 2 + 1.2);
      return [t.x + r * Math.cos((a * Math.PI) / 4), 1.55, t.y + r * Math.sin((a * Math.PI) / 4)] as V3;
    })).filter((e) => !hides.some((h) => h.walls.some((w) => e[0] * w.nx + e[2] * w.nz - w.d < 0.1))).filter((_, i, l) => i % Math.ceil(l.length / 8) === 0);
    return { under: pack(s, m, under, gap, eyes, UNDER_CAP), over: pack(s, m, over, gap, eyes, OVER_CAP) };
  }
}

/** Draw data, each splat's colour averaged over where you can stand, far to near. */
function pack(s: DecodedSplats, m: number[], list: number[], distance: Map<number, number>, eyes: V3[], cap: number): Float32Array {
  if (list.length > cap) {
    const worth = new Map(list.map((i) => {
      const c = i * 3, a = s.scales[c]!, b = s.scales[c + 1]!, d = s.scales[c + 2]!;
      return [i, (s.opacity[i]! * Math.min(0.04, Math.max(a * b, a * d, b * d))) / Math.max(1, distance.get(i)!) ** 2];
    }));
    list = list.sort((a, b) => worth.get(b)! - worth.get(a)!).slice(0, cap);
  }
  list.sort((a, b) => distance.get(b)! - distance.get(a)!);
  const out = new Float32Array(list.length * FLOATS_PER_SPLAT), sum = new Float64Array(15), at = [0, 0, 0];
  list.forEach((i, k) => {
    const c = i * 3, q = i * 4, o = k * FLOATS_PER_SPLAT;
    out.set(s.centers.subarray(c, c + 3), o);
    out[o + 3] = s.opacity[i]!;
    out.set(s.quats.subarray(q, q + 4), o + 4);
    out.set(s.scales.subarray(c, c + 3), o + 8);
    out.set(s.rgb.subarray(c, c + 3), o + 12);
    if (s.sh.length && eyes.length) {
      sum.fill(0);
      const X = s.centers[c]!, Y = s.centers[c + 1]!, Z = s.centers[c + 2]!;
      const x = m[0]! * X + m[4]! * Y + m[8]! * Z + m[12]!, y = m[1]! * X + m[5]! * Y + m[9]! * Z + m[13]!, z = m[2]! * X + m[6]! * Y + m[10]! * Z + m[14]!;
      for (const e of eyes) {
        const dx = x - e[0], dy = y - e[1], dz = z - e[2], l = Math.hypot(dx, dy, dz) || 1;
        shBasis((m[0]! * dx + m[1]! * dy + m[2]! * dz) / l, (m[4]! * dx + m[5]! * dy + m[6]! * dz) / l, (m[8]! * dx + m[9]! * dy + m[10]! * dz) / l, basis);
        for (let w = 0; w < 15; w++) sum[w]! += basis[w]! / eyes.length;
      }
      at[0] = i * 9; at[1] = i * 15; at[2] = i * 21;
      addSh(out, o + 12, s.sh, at, sum);
    }
    for (let w = 12; w < 15; w++) out[o + w] = Math.max(0, out[o + w]!);
  });
  return out;
}

/** Back to front for an eye in the capture's own frame: which splat to draw when. */
export function drawOrder(centers: Float32Array, x: number, y: number, z: number): Uint32Array {
  const n = centers.length / 3, key = new Float64Array(n);
  // Distance in the high bits, index in the low ones: one plain numeric sort.
  for (let i = 0; i < n; i++) {
    const d = Math.hypot(centers[i * 3]! - x, centers[i * 3 + 1]! - y, centers[i * 3 + 2]! - z);
    key[i] = Math.floor((1000 - Math.min(999, d)) * 4096) * 1048576 + i;
  }
  key.sort();
  return Uint32Array.from(key, (v) => v % 1048576);
}
