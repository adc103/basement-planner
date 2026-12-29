import type { DepthView } from './wall-finder.js';

/** One depth picture as the headset gave it: packed millimeters and the raw 16 bits, row by row. */
export interface RawDepth {
  width: number;
  height: number;
  /** RGBA8: millimeters low and high byte, then the raw value's. */
  rgba: Uint8Array;
  projection: number[];
  pose: number[];
  /** A depth-buffer value to be undone with the clip planes, not a distance. */
  buffer: boolean;
  near: number;
  far: number;
}

/** Distances from it, with the first row at the top when `flip` says the headset sends the last row first. */
export function decode(f: RawDepth, flip: boolean): DepthView {
  const { width: w, height: h, rgba } = f, depth = new Float32Array(w * h);
  for (let r = 0; r < h; r++)
    for (let c = 0; c < w; c++) {
      const k = (r * w + c) * 4;
      let d = (rgba[k]! + 256 * rgba[k + 1]!) / 1000;
      if (f.buffer) {
        const raw = (rgba[k + 2]! + 256 * rgba[k + 3]!) / 65535;
        d = raw > 0 && raw < 1 ? 1 / ((1 - raw) / f.near + (Number.isFinite(f.far) ? raw / f.far : 0)) : 0;
      }
      depth[(flip ? h - 1 - r : r) * w + c] = d > 0.1 && d < 15 ? d : 0;
    }
  return { width: w, height: h, depth, projection: f.projection, pose: f.pose };
}

/** How well a picture sits on the floor: the share of it at floor height, less what would be under it. */
export function floorFit(v: DepthView): number {
  let floor = 0, under = 0, all = 0;
  const { width: w, height: h, projection: p, pose: m } = v;
  for (let r = 0; r < h; r += 4)
    for (let c = 0; c < w; c += 4) {
      const d = v.depth[r * w + c]!;
      if (!(d > 0.3 && d < 5)) continue;
      const x = (d * (((c + 0.5) / w) * 2 - 1 + p[8]!)) / p[0]!, y = (d * (1 - ((r + 0.5) / h) * 2 + p[9]!)) / p[5]!;
      const up = m[1]! * x + m[5]! * y - m[9]! * d + m[13]!;
      all++;
      if (Math.abs(up) < 0.1) floor++;
      else if (up < -0.2) under++;
    }
  return all ? (floor - under) / all : 0;
}

/**
 * How far along a ray (meters) it meets the real surface in a depth picture, stepping 1 cm at a time; null when the
 * picture has nothing there. The picture should be from the same moment, the head held still.
 */
export function rayHitDepth(v: DepthView, o: ArrayLike<number>, d: ArrayLike<number>, maxT = 6): number | null {
  const { width: w, height: h, projection: p, pose: m } = v;
  // The picture's camera from the room: the inverse of a rigid pose.
  const cam = (x: number, y: number, z: number) => {
    const X = x - m[12]!, Y = y - m[13]!, Z = z - m[14]!;
    return [m[0]! * X + m[1]! * Y + m[2]! * Z, m[4]! * X + m[5]! * Y + m[6]! * Z, m[8]! * X + m[9]! * Y + m[10]! * Z] as const;
  };
  let inView = false;
  for (let t = 0.15; t <= maxT; t += 0.01) {
    const [x, y, z] = cam(o[0]! + d[0]! * t, o[1]! + d[1]! * t, o[2]! + d[2]! * t);
    const ahead = -z;
    if (ahead < 0.1) continue;
    const c = Math.floor((((p[0]! * x) / ahead - p[8]!) + 1) / 2 * w), r = Math.floor((1 - ((p[5]! * y) / ahead - p[9]!)) / 2 * h);
    if (c < 0 || r < 0 || c >= w || r >= h) { if (inView) return null; continue; }
    inView = true;
    const s = v.depth[r * w + c]!;
    if (s > 0 && ahead >= s) return t;
  }
  return null;
}
