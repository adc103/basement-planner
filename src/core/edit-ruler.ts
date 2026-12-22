import { ROTATE_HANDLE_OFFSET_IN, type ResizeAxes, type VolumeBounds } from './handles.js';
import { INCH_M } from './units.js';

const step = Math.PI / 12;

/** Signed shortest turn, including when a drag crosses north. */
export function turnDelta(start: number, end: number): number {
  return Math.atan2(Math.sin(end - start), Math.cos(end - start));
}

/** Tick on arrival at a heading, not halfway between headings. */
export function crossedHeading(from: number, to: number): boolean {
  const a = from / step;
  const b = a + turnDelta(from, to) / step;
  // Ignore floating point noise at exact marks. A fast pass may skip
  // the held band entirely and should still tick once.
  const band = 1e-8;
  return b > a ? Math.floor(b + band) > Math.floor(a + band)
    : Math.ceil(b - band) < Math.ceil(a - band);
}

/** Reused line endpoints. Inputs in plan inches, output in plan-space metres. */
export class EditRuler {
  onHeading = false;
  readonly points: number[] = [];
  static readonly capacity = 2 * (36 + 2 + 13);

  private line(x: number, y: number, z: number, u: number, v: number, w: number): void {
    this.points.push(x * INCH_M, z * INCH_M, y * INCH_M, u * INCH_M, w * INCH_M, v * INCH_M);
  }

  private span(x: number, y: number, z: number, u: number, v: number, w: number, dx: number, dy: number): void {
    this.line(x, y, z, u, v, w);
    this.line(x - dx, y - dy, z, x + dx, y + dy, z);
    this.line(u - dx, v - dy, w, u + dx, v + dy, w);
  }

  move(x: number, y: number, u: number, v: number, z: number): void {
    this.points.length = 0;
    this.onHeading = false;
    const d = Math.hypot(u - x, v - y);
    if (d < .25) return;
    this.span(x, y, z, u, v, z, (y - v) / d, (u - x) / d);
  }

  resize(v: VolumeBounds, h: ResizeAxes): void {
    this.points.length = 0;
    this.onHeading = false;
    const c = Math.cos(v.yaw), s = Math.sin(v.yaw);
    const z = v.z + v.height;
    if (h.top) {
      this.span(v.x, v.y, v.z, v.x, v.y, z, c, s);
      return;
    }
    const dx = c * v.width / 2, dy = s * v.width / 2;
    const ux = -s * v.depth / 2, uy = c * v.depth / 2;
    if (h.sx) {
      const x = v.x + h.sy * ux, y = v.y + h.sy * uy;
      this.span(x - dx, y - dy, z, x + dx, y + dy, z, -s, c);
    }
    if (h.sy) {
      const x = v.x + h.sx * dx, y = v.y + h.sx * dy;
      this.span(x - ux, y - uy, z, x + ux, y + uy, z, c, s);
    }
  }

  turn(x: number, y: number, z: number, depth: number, start: number, end: number): void {
    this.points.length = 0;
    this.onHeading = Math.abs(end - Math.round(end / step) * step) < 1e-8;
    const radius = depth / 2 + ROTATE_HANDLE_OFFSET_IN;
    const delta = turnDelta(start, end);
    const count = Math.max(1, Math.ceil(Math.abs(delta) / (step / 3)));
    let u = x - radius * Math.sin(start), v = y + radius * Math.cos(start);
    this.line(x, y, z, u, v, z);
    for (let i = 1; i <= count; i++) {
      const a = start + delta * i / count;
      const nx = x - radius * Math.sin(a), ny = y + radius * Math.cos(a);
      this.line(u, v, z, nx, ny, z);
      u = nx;
      v = ny;
    }
    this.line(x, y, z, u, v, z);
    start = start % (2 * Math.PI);
    const last = start + delta;
    for (let i = Math.ceil(Math.min(start, last) / step); i <= Math.floor(Math.max(start, last) / step); i++) {
      const dx = -Math.sin(i * step), dy = Math.cos(i * step);
      this.line(x + dx * (radius - 1), y + dy * (radius - 1), z,
        x + dx * (radius + 1), y + dy * (radius + 1), z);
    }
  }
}
