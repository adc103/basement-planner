/**
 * Finding a whole real wall from one point: the scan's (or Space Setup's)
 * wall points around where you pointed are fitted with a line, which is then
 * followed in both directions as long as the wall continues, bridging gaps up
 * to a doorway's width. Doorways are gaps in that line.
 *
 * Points: x, y, nx, ny per point, plan meters (normals may point either way).
 */

export interface DetectedWall {
  /** Ends on the plan, meters (on the wall face the points lie on). */
  a: { x: number; y: number };
  b: { x: number; y: number };
  /** Unit normal of the face. */
  n: { x: number; y: number };
  /** Gaps along the wall from a, meters (doorway-sized or not). */
  gaps: { from: number; to: number }[];
  /** Points that make it up, and how far they stray from the line (rms, meters). */
  support: number;
  rms: number;
}

export interface DetectOptions {
  /** How near the pointed spot the wall's points must be, meters. */
  search: number;
  /** How far from the line a point may be and still be on the wall, meters. */
  band: number;
  /** Largest gap bridged (a doorway), meters. */
  maxGap: number;
  /** Shortest wall worth adding, meters. */
  minLength: number;
}

export const DETECT_DEFAULTS: DetectOptions = { search: 0.3, band: 0.04, maxGap: 1.3, minLength: 0.4 };

export function detectWall(points: Float32Array, at: { x: number; y: number }, opts: Partial<DetectOptions> = {}): DetectedWall | null {
  const o = { ...DETECT_DEFAULTS, ...opts };
  const n = points.length / 4;
  // 1. Seed: points near the spot; their main direction (normals folded to one side).
  let sx = 0, sy = 0, cnt = 0;
  let nx0 = 0, ny0 = 0;
  for (let i = 0; i < n; i++) {
    const x = points[i * 4]!, y = points[i * 4 + 1]!;
    if (Math.hypot(x - at.x, y - at.y) > o.search) continue;
    let px = points[i * 4 + 2]!, py = points[i * 4 + 3]!;
    if (cnt && px * nx0 + py * ny0 < 0) {
      px = -px;
      py = -py;
    }
    nx0 += px;
    ny0 += py;
    sx += x;
    sy += y;
    cnt++;
  }
  if (cnt < 5) return null;
  let nl = Math.hypot(nx0, ny0);
  if (nl < 1e-6) return null;
  let nx = nx0 / nl, ny = ny0 / nl;
  let cx = sx / cnt, cy = sy / cnt;
  // 2. Refit the line twice: every point on it (within reach of the seed), least squares.
  let onLine: number[] = [];
  for (let pass = 0; pass < 3; pass++) {
    const ux = -ny, uy = nx;
    onLine = [];
    let mx = 0, my = 0;
    for (let i = 0; i < n; i++) {
      const x = points[i * 4]!, y = points[i * 4 + 1]!;
      if (Math.abs(points[i * 4 + 2]! * nx + points[i * 4 + 3]! * ny) < 0.85) continue;
      const off = (x - cx) * nx + (y - cy) * ny;
      if (Math.abs(off) > o.band * (pass === 0 ? 2 : 1)) continue;
      // Only near the seed on the first pass, so a parallel wall far away can't pull it.
      if (pass === 0 && Math.abs((x - cx) * ux + (y - cy) * uy) > 1.5) continue;
      onLine.push(i);
      mx += x;
      my += y;
    }
    if (onLine.length < 5) return null;
    mx /= onLine.length;
    my /= onLine.length;
    // Principal direction of the inliers.
    let sxx = 0, sxy = 0, syy = 0;
    for (const i of onLine) {
      const dx = points[i * 4]! - mx, dy = points[i * 4 + 1]! - my;
      sxx += dx * dx;
      sxy += dx * dy;
      syy += dy * dy;
    }
    const ang = 0.5 * Math.atan2(2 * sxy, sxx - syy);
    const dirx = Math.cos(ang), diry = Math.sin(ang);
    // Normal keeps the side it had.
    let nnx = -diry, nny = dirx;
    if (nnx * nx + nny * ny < 0) {
      nnx = -nnx;
      nny = -nny;
    }
    nx = nnx;
    ny = nny;
    cx = mx;
    cy = my;
  }
  // 3. Follow the wall from the pointed spot both ways, bridging gaps up to a doorway.
  const ux = -ny, uy = nx;
  const ts = onLine.map((i) => (points[i * 4]! - cx) * ux + (points[i * 4 + 1]! - cy) * uy).sort((p, q) => p - q);
  const t0 = (at.x - cx) * ux + (at.y - cy) * uy;
  // Start at the inlier nearest the spot.
  let k = 0;
  for (let i = 1; i < ts.length; i++) if (Math.abs(ts[i]! - t0) < Math.abs(ts[k]! - t0)) k = i;
  let lo = k, hi = k;
  while (lo > 0 && ts[lo]! - ts[lo - 1]! <= o.maxGap) lo--;
  while (hi < ts.length - 1 && ts[hi + 1]! - ts[hi]! <= o.maxGap) hi++;
  if (ts[hi]! - ts[lo]! < o.minLength) return null;
  // A gap's true edges lie somewhere between the last point and the next one:
  // take them half a point spacing in from each (the typical spacing on this wall).
  const steps: number[] = [];
  for (let i = lo; i < hi; i++) steps.push(ts[i + 1]! - ts[i]!);
  const spacing = steps.length ? [...steps].sort((p, q) => p - q)[Math.floor(steps.length / 2)]! : 0;
  // The wall itself runs on past its last points by about half a spacing too.
  const from = ts[lo]! - spacing / 2;
  const to = ts[hi]! + spacing / 2;
  const gaps: { from: number; to: number }[] = [];
  for (let i = lo; i < hi; i++) if (ts[i + 1]! - ts[i]! > 0.3) gaps.push({ from: ts[i]! - from + spacing / 2, to: ts[i + 1]! - from - spacing / 2 });
  let sq = 0;
  for (const i of onLine) sq += ((points[i * 4]! - cx) * nx + (points[i * 4 + 1]! - cy) * ny) ** 2;
  return {
    a: { x: cx + ux * from, y: cy + uy * from },
    b: { x: cx + ux * to, y: cy + uy * to },
    n: { x: nx, y: ny },
    gaps,
    support: hi - lo + 1,
    rms: Math.sqrt(sq / onLine.length),
  };
}

/** The doorway-sized gap of a wall at a spot along it (meters from a), if any. */
export function doorwayAt(wall: DetectedWall, along: number, minWidth = 0.55, maxWidth = 1.3): { from: number; to: number } | null {
  for (const g of wall.gaps) {
    const w = g.to - g.from;
    if (w >= minWidth && w <= maxWidth && along >= g.from - 0.1 && along <= g.to + 0.1) return g;
  }
  return null;
}

/** A wall end close to an existing corner joins it; close to another wall's line, it meets it (inches). */
export function snapWallEnds(
  walls: { a: { x: number; y: number }; b: { x: number; y: number } }[],
  nodes: { x: number; y: number }[],
  a: { x: number; y: number },
  b: { x: number; y: number },
  tol: number,
): { a: { x: number; y: number }; b: { x: number; y: number } } {
  const dir = { x: b.x - a.x, y: b.y - a.y };
  const fix = (p: { x: number; y: number }) => {
    let best: { x: number; y: number } | null = null;
    let bestD = tol;
    for (const n of nodes) {
      const d = Math.hypot(n.x - p.x, n.y - p.y);
      if (d <= bestD) {
        bestD = d;
        best = { x: n.x, y: n.y };
      }
    }
    if (best) return best;
    // Meet another wall: where the two lines cross, if near this end and on (or just past) that wall.
    for (const w of walls) {
      const e = { x: w.b.x - w.a.x, y: w.b.y - w.a.y };
      const den = dir.x * e.y - dir.y * e.x;
      if (Math.abs(den) < 1e-6 * Math.hypot(dir.x, dir.y) * Math.hypot(e.x, e.y)) continue;
      const s = ((w.a.x - a.x) * e.y - (w.a.y - a.y) * e.x) / den;
      const x = { x: a.x + dir.x * s, y: a.y + dir.y * s };
      const el = Math.hypot(e.x, e.y);
      const along = ((x.x - w.a.x) * e.x + (x.y - w.a.y) * e.y) / el;
      if (along < -tol || along > el + tol) continue;
      const d = Math.hypot(x.x - p.x, x.y - p.y);
      if (d <= bestD) {
        bestD = d;
        best = x;
      }
    }
    return best ?? p;
  };
  return { a: fix(a), b: fix(b) };
}
