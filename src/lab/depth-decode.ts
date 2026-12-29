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
