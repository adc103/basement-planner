/** One depth picture. Meters, y up, floor at 0. */
export interface DepthView {
  width: number;
  height: number;
  /** Distance along the view axis for each pixel, meters, 0 where there is none; first row at the top. */
  depth: Float32Array;
  /** Column-major, as WebXR gives them. */
  projection: ArrayLike<number>;
  pose: ArrayLike<number>;
}

/** One depth picture as the headset gave it: packed millimeters and the raw 16 bits, row by row. */
export interface RawDepth {
  width: number;
  height: number;
  /** RGBA8: millimeters low and high byte, then the raw value's. */
  rgba: Uint8Array;
  projection: number[];
  pose: number[];
  /** A depth-buffer value to be undone with the clip planes, not a distance. */
  calibration?: Record<string, unknown>;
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

/** Intersect the controller ray with the latest measured depth image.
 * The march finds pixels; the returned distance is the actual depth
 * intersection in that pixel. Occluded space is not a surface. */
export function rayHitDepth(v: DepthView, o: ArrayLike<number>, d: ArrayLike<number>, maxT = 6): number | null {
  const { width: w, height: h, projection: p, pose: m, depth } = v;
  const X = o[0] - m[12], Y = o[1] - m[13], Z = o[2] - m[14];
  const ox = m[0]*X + m[1]*Y + m[2]*Z, oy = m[4]*X + m[5]*Y + m[6]*Z;
  const oz = -(m[8]*X + m[9]*Y + m[10]*Z);
  const dx = m[0]*d[0] + m[1]*d[1] + m[2]*d[2], dy = m[4]*d[0] + m[5]*d[1] + m[6]*d[2];
  const dz = -(m[8]*d[0] + m[9]*d[1] + m[10]*d[2]);
  if (dz <= 0) return null;
  let previous = -1;
  for (let t = .15; t <= maxT; t += .01) {
    const ahead = oz + dz*t;
    if (ahead < .1) continue;
    const c = Math.floor((1 - p[8] + p[0]*(ox + dx*t)/ahead)*w/2);
    const r = Math.floor((1 + p[9] - p[5]*(oy + dy*t)/ahead)*h/2);
    if (c < 0 || r < 0 || c >= w || r >= h) continue;
    const index = r*w + c;
    if (index === previous) continue;
    previous = index;
    const s = depth[index], hit = (s - oz)/dz;
    if (!(s > 0 && hit >= .15 && hit <= maxT)) continue;
    // The ray must meet this pixel at its measured distance, not merely
    // pass behind it when the view ray crosses another object's edge.
    if (Math.floor((1 - p[8] + p[0]*(ox + dx*hit)/s)*w/2) === c &&
        Math.floor((1 + p[9] - p[5]*(oy + dy*hit)/s)*h/2) === r) return hit;
  }
  return null;
}

/**
 * The wall at a spot someone pointed at in a depth picture: an upright plane through the points within `radius` of
 * it, found by trying planes through pairs of them and keeping the one most lie on (so a ceiling or a shelf edge
 * next to the spot does not tip it). Its middle, the way it faces (level, towards `eye`), and how many points lie on
 * it. Null when no upright plane holds enough of them.
 */
export function wallAt(v: DepthView, p: ArrayLike<number>, eye: ArrayLike<number>, radius = 0.25, strip?: [number, number]): { n: [number, number]; at: [number, number, number]; on: number; of: number } | null {
  const { width: w, height: h, projection: q, pose: m } = v;
  const xs: number[] = [];
  const r2 = radius * radius;
  for (let r = 0; r < h; r++)
    for (let c = 0; c < w; c++) {
      const d = v.depth[r * w + c]!;
      if (!(d > 0.1)) continue;
      const x = (d * (((c + 0.5) / w) * 2 - 1 + q[8]!)) / q[0]!, y = (d * (1 - ((r + 0.5) / h) * 2 + q[9]!)) / q[5]!, z = -d;
      const X = m[0]! * x + m[4]! * y + m[8]! * z + m[12]!, Y = m[1]! * x + m[5]! * y + m[9]! * z + m[13]!, Z = m[2]! * x + m[6]! * y + m[10]! * z + m[14]!;
      if (strip && (Y < strip[0] || Y > strip[1])) continue;
      if ((X - p[0]!) ** 2 + (Y - p[1]!) ** 2 + (Z - p[2]!) ** 2 < r2) xs.push(X, Y, Z);
    }
  const n = xs.length / 3;
  if (n < 20) return null;
  const TOL = 0.015;
  let seed = 12345;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  let best = 0, bx = 0, bz = 0, bo = 0;
  for (let k = 0; k < 300; k++) {
    const i = Math.floor(rnd() * n), j = Math.floor(rnd() * n);
    const dx = xs[j * 3]! - xs[i * 3]!, dz = xs[j * 3 + 2]! - xs[i * 3 + 2]!, l = Math.hypot(dx, dz);
    if (l < 0.05) continue;
    const nx = -dz / l, nz = dx / l, o = nx * xs[i * 3]! + nz * xs[i * 3 + 2]!;
    let on = 0;
    for (let t = 0; t < n; t++) if (Math.abs(nx * xs[t * 3]! + nz * xs[t * 3 + 2]! - o) < TOL) on++;
    if (on > best) { best = on; bx = nx; bz = nz; bo = o; }
  }
  if (best < 15 || best < n * 0.3) return null;
  // Settle it on everything that lies on it: the level line through them that fits best.
  let cx = 0, cy = 0, cz = 0, k = 0;
  const on: number[] = [];
  for (let t = 0; t < n; t++) if (Math.abs(bx * xs[t * 3]! + bz * xs[t * 3 + 2]! - bo) < TOL) { on.push(t); cx += xs[t * 3]!; cy += xs[t * 3 + 1]!; cz += xs[t * 3 + 2]!; k++; }
  cx /= k; cy /= k; cz /= k;
  let sxx = 0, sxz = 0, szz = 0;
  for (const t of on) { const a = xs[t * 3]! - cx, b = xs[t * 3 + 2]! - cz; sxx += a * a; sxz += a * b; szz += b * b; }
  const ang = 0.5 * Math.atan2(2 * sxz, sxx - szz);
  let nx = -Math.sin(ang), nz = Math.cos(ang);
  if (on.length < 3 || !(Math.hypot(sxx, szz) > 1e-6)) { nx = bx; nz = bz; }
  if (nx * (eye[0]! - cx) + nz * (eye[2]! - cz) < 0) { nx = -nx; nz = -nz; }
  return { n: [nx, nz], at: [cx, cy, cz], on: k, of: n };
}

/** Counts how many points lie at each height, so the ceiling shows as the height with by far the most. */
export class CeilingFinder {
  private readonly bins = new Float64Array(120); // 1.9 to 4.3 m, 2 cm each

  add(v: DepthView): void {
    const { width: w, height: h, projection: p, pose: m } = v;
    for (let r = 0; r < h; r += 2)
      for (let c = 0; c < w; c += 2) {
        const d = v.depth[r * w + c]!;
        if (!(d > 0.3 && d < 5)) continue;
        const x = (d * (((c + 0.5) / w) * 2 - 1 + p[8]!)) / p[0]!, y = (d * (1 - ((r + 0.5) / h) * 2 + p[9]!)) / p[5]!;
        const k = Math.floor((m[1]! * x + m[5]! * y - m[9]! * d + m[13]! - 1.9) / 0.02);
        if (k >= 0 && k < this.bins.length) this.bins[k]!++;
      }
  }

  /** Null until enough of it has been seen. */
  height(): number | null {
    let best = 0, all = 0;
    this.bins.forEach((n, k) => { all += n; if (n > this.bins[best]!) best = k; });
    let near = 0, sum = 0;
    for (let k = Math.max(0, best - 2); k <= Math.min(this.bins.length - 1, best + 2); k++) { near += this.bins[k]!; sum += this.bins[k]! * k; }
    return near > 500 && near > all * 0.25 ? 1.9 + (sum / near + 0.5) * 0.02 : null;
  }
}
