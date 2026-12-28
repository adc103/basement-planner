import { cellRay, drawSplat, type EyeGrid, type EyeView, eyeView, GRID_H, GRID_W, inPicture, PRUNE_MIN_SHARE, toCell, toView } from './cutPrune.js';
import { FLOATS_PER_SPLAT } from './cutSplatData.js';
import type { HideFill, HideTarget } from './hide-fill.js';

/**
 * Leaves out of what stands in for hidden objects the splats that never show there: outside the object's
 * pixels, or behind nearer ones, from everywhere you can stand. The same idea and kernel as cutPrune, with
 * the object's own shape in place of a hole in a wall.
 */

type V3 = [number, number, number];
/** A rebuilt floor, wall or top in the splats' frame: solid where it is opaque. */
interface Laid { o: V3; u: V3; v: V3; n: V3; span: number; size: number; rgba: Uint8Array }
/** Eyes round each object: this far out from it (m), in this many directions, at these heights. */
const DISTS = [0.4, 1, 1.9, 3.4], AROUND = 14, HEIGHTS = [1.1, 1.65];

const CELL_AT = [[0, 0], [1, 0], [0, 1], [1, 1], [0.5, 0.5]] as const;

/** Where you can stand round an object, plan space: not inside or behind the walls beside it. */
export function hideEyes(t: HideTarget): V3[] {
  const r = Math.hypot(t.width, t.depth) / 2, eyes: V3[] = [];
  for (const [i, d] of DISTS.entries()) for (let k = 0; k < AROUND; k++) {
    // Every other ring turned half a step, so few directions are repeated.
    const a = ((k + (i % 2) / 2) * 2 * Math.PI) / AROUND, x = t.x + (r + d) * Math.cos(a), z = t.y + (r + d) * Math.sin(a);
    if (t.walls.some((w) => x * w.nx + z * w.nz - w.d < 0.1)) continue;
    for (const y of HEIGHTS) eyes.push([x, y, z]);
  }
  return eyes;
}

/** One eye at a time, so the worker can answer other requests between steps. */
export class HidePruner {
  private readonly underShare: Float32Array;
  private readonly overShare: Float32Array;
  private readonly work: { pictures: Laid[]; eye: V3; mask: Float32Array; center: V3; radius: number }[] = [];
  private readonly up: V3;
  private readonly size: Float32Array[];
  private next = 0;
  private looked = 0;
  constructor(private readonly under: Float32Array, private readonly over: Float32Array, toPlan: ArrayLike<number>, targets: readonly HideTarget[], fills: readonly HideFill[]) {
    this.underShare = new Float32Array(under.length / FLOATS_PER_SPLAT);
    this.overShare = new Float32Array(over.length / FLOATS_PER_SPLAT);
    this.size = [under, over].map((d) => Float32Array.from({ length: d.length / FLOATS_PER_SPLAT }, (_, k) => 3.2 * Math.max(d[k * FLOATS_PER_SPLAT + 8]!, d[k * FLOATS_PER_SPLAT + 9]!, d[k * FLOATS_PER_SPLAT + 10]!)));
    const m = toPlan, back = (x: number, y: number, z: number): V3 => {
      const q = [x - m[12]!, y - m[13]!, z - m[14]!];
      return [m[0]! * q[0]! + m[1]! * q[1]! + m[2]! * q[2]!, m[4]! * q[0]! + m[5]! * q[1]! + m[6]! * q[2]!, m[8]! * q[0]! + m[9]! * q[1]! + m[10]! * q[2]!];
    };
    this.up = [m[1]!, m[5]!, m[9]!];
    for (const t of targets) {
      const wide = fills.find((f) => f.id === t.id)?.masks[0];
      if (!wide?.length) continue;
      const mask = new Float32Array(wide.length), lo: V3 = [Infinity, Infinity, Infinity], hi: V3 = [-Infinity, -Infinity, -Infinity];
      for (let i = 0; i < wide.length; i += 3) {
        const q = back(wide[i]!, wide[i + 1]!, wide[i + 2]!);
        for (let a = 0; a < 3; a++) { mask[i + a] = q[a]!; lo[a] = Math.min(lo[a]!, q[a]!); hi[a] = Math.max(hi[a]!, q[a]!); }
      }
      const center = lo.map((v, a) => (v + hi[a]!) / 2) as V3, radius = Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) / 2;
      const turn = (d: readonly number[]): V3 => [m[0]! * d[0]! + m[1]! * d[1]! + m[2]! * d[2]!, m[4]! * d[0]! + m[5]! * d[1]! + m[6]! * d[2]!, m[8]! * d[0]! + m[9]! * d[1]! + m[10]! * d[2]!];
      const pictures = fills.find((f) => f.id === t.id)!.pictures.map((p) => {
        const u = turn(p.u), v = turn(p.v);
        return { o: back(...p.origin), u, v, n: [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]] as V3, span: p.span, size: p.size, rgba: p.rgba };
      });
      for (const e of hideEyes(t)) this.work.push({ pictures, eye: back(...e), mask, center, radius });
    }
  }
  get steps(): number { return this.work.length; }
  step(): boolean {
    const job = this.work[this.next++];
    if (job && this.look(job)) this.looked++;
    return this.next >= this.work.length;
  }
  /** One bit a splat, the under ones first; null when nothing could be seen from anywhere (keep all). */
  result(): Uint8Array | null {
    if (!this.looked) return null;
    const a = this.underShare.length, n = a + this.overShare.length, keep = new Uint8Array(Math.ceil(n / 8));
    for (let i = 0; i < n; i++) if ((i < a ? this.underShare[i]! : this.overShare[i - a]!) >= PRUNE_MIN_SHARE) keep[i >> 3]! |= 1 << (i & 7);
    return keep;
  }
  /** The rebuilt surfaces lie over the first layer. */
  private cover(pictures: Laid[], view: EyeView, grid: EyeGrid, T: Float32Array): void {
    for (const p of pictures) for (let y = grid.minY; y <= grid.maxY; y++) for (let x = grid.minX; x <= grid.maxX; x++) {
      if (!grid.mask[y * GRID_W + x]) continue;
      // The least it covers anywhere in the cell.
      let least = 255;
      for (const [a, b] of CELL_AT) {
        const d = cellRay(view, x + a, y + b), along = p.n[0] * d[0] + p.n[1] * d[1] + p.n[2] * d[2];
        const t = (p.n[0] * (p.o[0] - view.eye[0]) + p.n[1] * (p.o[1] - view.eye[1]) + p.n[2] * (p.o[2] - view.eye[2])) / along;
        if (!(t > 0) || !Number.isFinite(t)) { least = 0; break; }
        const q = [view.eye[0] + d[0] * t - p.o[0], view.eye[1] + d[1] * t - p.o[1], view.eye[2] + d[2] * t - p.o[2]];
        const i = Math.floor(((q[0]! * p.u[0] + q[1]! * p.u[1] + q[2]! * p.u[2]) / p.span + 0.5) * p.size), j = Math.floor(((q[0]! * p.v[0] + q[1]! * p.v[1] + q[2]! * p.v[2]) / p.span + 0.5) * p.size);
        least = i < 0 || j < 0 || i >= p.size || j >= p.size ? 0 : Math.min(least, p.rgba[(j * p.size + i) * 4 + 3]!);
        if (!least) break;
      }
      T[y * GRID_W + x]! *= 1 - least / 255;
    }
  }
  private look({ pictures, eye, mask, center, radius }: (typeof this.work)[number]): boolean {
    const view = eyeView(eye, center, this.up), cells = new Uint8Array(GRID_W * GRID_H);
    let minX = GRID_W, maxX = -1, minY = GRID_H, maxY = -1;
    // The object's pixels, one cell generous.
    for (let i = 0; i < mask.length; i += 9) {
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, front = true;
      for (let j = i; j < i + 9; j += 3) {
        const v = toView(view, [mask[j]!, mask[j + 1]!, mask[j + 2]!]);
        if (v[2] > -0.05) { front = false; break; }
        const [x, y] = toCell(v);
        x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
      }
      if (!front) continue;
      const a = Math.max(0, Math.floor(x0) - 1), b = Math.min(GRID_W - 1, Math.floor(x1) + 1), c = Math.max(0, Math.floor(y0) - 1), d = Math.min(GRID_H - 1, Math.floor(y1) + 1);
      if (a > b || c > d) continue;
      for (let y = c; y <= d; y++) cells.fill(1, y * GRID_W + a, y * GRID_W + b + 1);
      minX = Math.min(minX, a); maxX = Math.max(maxX, b); minY = Math.min(minY, c); maxY = Math.max(maxY, d);
    }
    if (maxX < 0) return false;
    const grid = { mask: cells, minX, maxX, minY, maxY }, T = new Float32Array(GRID_W * GRID_H).fill(1);
    const far = center.map((v, a) => v - eye[a]!) as V3, reach = Math.hypot(...far), dir = far.map((v) => v / reach) as V3, spread = radius / reach;
    // As drawn: the floor and walls first, everything else over them. So front to back is the other way round.
    for (const [layer, data, share] of [[1, this.over, this.overShare], [0, this.under, this.underShare]] as const) {
      if (!layer) this.cover(pictures, view, grid, T);
      const sizes = this.size[layer]!, near: { k: number; d: number }[] = [];
      for (let k = 0; k < share.length; k++) {
        const f = k * FLOATS_PER_SPLAT, x = data[f]! - eye[0], y = data[f + 1]! - eye[1], z = data[f + 2]! - eye[2];
        const along = x * dir[0] + y * dir[1] + z * dir[2], d2 = x * x + y * y + z * z, room = Math.max(radius, along * spread * 1.15) + sizes[k]!;
        if (along < -sizes[k]! || d2 - along * along > room * room) continue;
        near.push({ k, d: d2 });
      }
      near.sort((a, b) => a.d - b.d);
      for (const { k } of near) {
        const f = k * FLOATS_PER_SPLAT, vc = toView(view, [data[f]!, data[f + 1]!, data[f + 2]!]);
        if (inPicture(vc)) drawSplat(data, k, view, vc, grid, T, share);
      }
    }
    return true;
  }
}
