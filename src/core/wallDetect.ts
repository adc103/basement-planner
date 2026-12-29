/**
 * Finding a whole real wall from one point: the scan's (or Space Setup's)
 * wall points around where you pointed are fitted with a line, which is then
 * followed in both directions as long as the wall continues, bridging gaps up
 * to a doorway's width. Openings are where it is clear from the floor up to
 * about head height.
 *
 * Points: x, y, nx, ny per point, plan meters (normals may point either way).
 */

import type { ScanRow } from './capture.js';

export interface DetectedWall {
  /** Ends on the plan, meters (on the wall face the points lie on). */
  a: { x: number; y: number };
  b: { x: number; y: number };
  /** Unit normal of the face. */
  n: { x: number; y: number };
  /** Openings along the wall from a, meters. `top` is how high they go, or null when they reach the ceiling. */
  gaps: { from: number; to: number; top: number | null }[];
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
  /** Which way the house's walls run, radians on the plan (any one of them). */
  square?: number;
  /** Which way the face that was pointed at looks, on the plan: near a corner it tells one wall from the next. */
  facing?: { x: number; y: number };
}

export const DETECT_DEFAULTS: DetectOptions = { search: 0.3, band: 0.04, maxGap: 1.3, minLength: 0.4 };

/** How far along the wall the first fit looks, meters, and how square to it a point's normal must be. */
const SEED_REACH = 1.5;
const SAME_WAY = 0.75;
const SQUARE_WITHIN = (6 * Math.PI) / 180;
const CLEAN_RMS = 0.03;
const CLEAN_COVER = 0.8;
/** Something this near the line means the wall carries on there: a bump, a shut door, a cabinet. */
const FILLED = 0.25;

/** An opening is clear from the floor to at least this high, meters: a hole in the scan of a wall is not. */
const CLEAR_TO = 1.75;
const NARROWEST = 0.3;
const COLUMN = 0.04;

/** `rows` is everything at each height, to find the openings; without it `points` stand for all of them. */
export function detectWall(points: Float32Array, at: { x: number; y: number }, opts: Partial<DetectOptions> = {}, rows?: ScanRow[]): DetectedWall | null {
  const o = { ...DETECT_DEFAULTS, ...opts };
  const n = points.length / 4;
  // 1. Seed: points near the spot; their main direction (normals folded to one side).
  let cnt = 0;
  let nx0 = 0, ny0 = 0;
  for (let i = 0; i < n; i++) {
    const x = points[i * 4]!, y = points[i * 4 + 1]!;
    if (Math.hypot(x - at.x, y - at.y) > o.search) continue;
    let px = points[i * 4 + 2]!, py = points[i * 4 + 3]!;
    if (o.facing && Math.abs(px * o.facing.x + py * o.facing.y) < 0.5) continue;
    if (cnt && px * nx0 + py * ny0 < 0) {
      px = -px;
      py = -py;
    }
    nx0 += px;
    ny0 += py;
    cnt++;
  }
  if (cnt < 5) return null;
  const nl = Math.hypot(nx0, ny0);
  if (nl < 1e-6) return null;
  // A scanned wall is bumpy, and its bumps can all lean one way: try the directions round that one, and keep
  // the line the most points near the spot lie on. Ties go to the face nearest the spot.
  const lean = Math.atan2(ny0, nx0);
  let nx = nx0 / nl, ny = ny0 / nl, cx = at.x, cy = at.y, bestScore = -1;
  for (let turn = -20; turn <= 20; turn++) {
    const tx = Math.cos(lean + (turn * Math.PI) / 180), ty = Math.sin(lean + (turn * Math.PI) / 180);
    const bins = new Map<number, number>();
    for (let i = 0; i < n; i++) {
      const dx = points[i * 4]! - at.x, dy = points[i * 4 + 1]! - at.y;
      if (Math.abs(dy * tx - dx * ty) > SEED_REACH) continue;
      if (Math.abs(points[i * 4 + 2]! * tx + points[i * 4 + 3]! * ty) < SAME_WAY) continue;
      const off = dx * tx + dy * ty;
      if (Math.abs(off) > o.search) continue;
      const bin = Math.floor(off / (o.band / 2));
      bins.set(bin, (bins.get(bin) ?? 0) + 1);
    }
    for (const bin of bins.keys()) {
      let count = 0;
      for (let k = -1; k <= 2; k++) count += bins.get(bin + k) ?? 0;
      const off = (bin + 1) * (o.band / 2);
      const score = count * (1 - Math.abs(off)) - Math.abs(turn) * 0.01;
      if (score <= bestScore) continue;
      bestScore = score;
      nx = tx;
      ny = ty;
      cx = at.x + tx * off;
      cy = at.y + ty * off;
    }
  }
  const free = follow(points, rows, at, o, { nx, ny, cx, cy }, false);
  if (o.square === undefined || !free) return free;
  // Houses are square: a wall within a few degrees of the others runs their way, and what is left is the bow of
  // the scan. Kept free when there is little of it that way, as with one that is really at an angle.
  const quarter = Math.PI / 2, from = Math.atan2(free.n.y, free.n.x);
  const to = o.square + Math.round((from - o.square) / quarter) * quarter;
  const turned = Math.abs(from - to) > SQUARE_WITHIN;
  // Tried from the spot when the first line was off: a pile of things or a rounded corner leans it.
  const mid = turned ? { cx: at.x, cy: at.y } : { cx: (free.a.x + free.b.x) / 2, cy: (free.a.y + free.b.y) / 2 };
  const way = turned ? o.square + Math.round((lean - o.square) / quarter) * quarter : to;
  const square = follow(points, rows, at, { ...o, band: o.band * 2 }, { nx: Math.cos(way), ny: Math.sin(way), ...mid }, true);
  const length = (w: DetectedWall) => Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y);
  const covers = square && solid(points, square) >= CLEAN_COVER ? length(square) / length(free) : 0;
  if (!turned) return covers >= 0.9 ? square : free;
  // At an angle to the rest of the house is rare, so it has to be clean, and most of it lost by going square.
  if (covers >= 0.5) return square;
  return free.rms < CLEAN_RMS && solid(points, free) >= CLEAN_COVER ? free : covers ? square : null;
}

/** Whether the scan has wall most of the way from one spot to another, meters. */
export function wallBetween(points: Float32Array, a: { x: number; y: number }, b: { x: number; y: number }): boolean {
  const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  return solid(points, { a, b, n: { x: -(b.y - a.y) / len, y: (b.x - a.x) / len }, gaps: [], support: 0, rms: 0 }, 0.12) >= 0.75;
}

/** How much of a wall's length has scan points on it, 0 to 1, in 10 cm steps. */
function solid(points: Float32Array, w: DetectedWall, band = 0.08): number {
  const len = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y), ux = (w.b.x - w.a.x) / len, uy = (w.b.y - w.a.y) / len;
  const seen = new Set<number>();
  for (let i = 0; i < points.length; i += 4) {
    const x = points[i]! - w.a.x, y = points[i + 1]! - w.a.y, t = x * ux + y * uy;
    if (t >= 0 && t <= len && Math.abs(x * w.n.x + y * w.n.y) < band) seen.add(Math.floor(t / 0.1));
  }
  return seen.size / Math.max(1, Math.ceil(len / 0.1));
}

/** From a first line, the wall on it: refit, then followed both ways from the spot. `fixed` keeps the direction. */
function follow(points: Float32Array, rows: ScanRow[] | undefined, at: { x: number; y: number }, o: DetectOptions,
  line: { nx: number; ny: number; cx: number; cy: number }, fixed: boolean): DetectedWall | null {
  let { nx, ny, cx, cy } = line;
  const n = points.length / 4;
  // 2. Refit the line twice: every point on it (within reach of the seed), least squares.
  let onLine: number[] = [];
  for (let pass = 0; pass < 3; pass++) {
    const ux = -ny, uy = nx;
    onLine = [];
    let mx = 0, my = 0;
    for (let i = 0; i < n; i++) {
      const x = points[i * 4]!, y = points[i * 4 + 1]!;
      if (Math.abs(points[i * 4 + 2]! * nx + points[i * 4 + 3]! * ny) < SAME_WAY) continue;
      const off = (x - cx) * nx + (y - cy) * ny;
      if (Math.abs(off) > o.band * (pass === 0 ? 2 : 1)) continue;
      // Only near the seed on the first pass, so a parallel wall far away can't pull it.
      if (pass === 0 && Math.abs((x - cx) * ux + (y - cy) * uy) > SEED_REACH) continue;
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
    if (fixed) {
      // The middle of the wall by offset, so a cabinet or curtain on part of it does not pull it out.
      const offs = onLine.map((i) => (points[i * 4]! - cx) * nx + (points[i * 4 + 1]! - cy) * ny).sort((p, q) => p - q);
      const off = offs[Math.floor(offs.length / 2)]!;
      cx += nx * off;
      cy += ny * off;
      continue;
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
  // Across an opening from the wall's end, the edge of the next wall is not more of this one.
  for (let i = lo; i < hi && ts[i]! - ts[lo]! < 0.2; i++) if (ts[i + 1]! - ts[i]! > 0.5) lo = i + 1;
  for (let i = hi; i > lo && ts[hi]! - ts[i]! < 0.2; i--) if (ts[i]! - ts[i - 1]! > 0.5) hi = i - 1;
  if (ts[hi]! - ts[lo]! < o.minLength) return null;
  // A gap's true edges lie somewhere between the last point and the next one:
  // take them half a point spacing in from each (the typical spacing on this wall).
  const steps: number[] = [];
  for (let i = lo; i < hi; i++) steps.push(ts[i + 1]! - ts[i]!);
  const spacing = steps.length ? [...steps].sort((p, q) => p - q)[Math.floor(steps.length / 2)]! : 0;
  // The wall itself runs on past its last points by about half a spacing too.
  const from = ts[lo]! - spacing / 2;
  const to = ts[hi]! + spacing / 2;
  const all = rows ?? [{ y: 0, points: points.filter((_, i) => i % 4 < 2) }];
  const gaps = openings(all, { x: cx + ux * from, y: cy + uy * from }, { x: ux, y: uy }, to - from);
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

/** Where a line `length` long is clear from the floor to head height. */
function openings(rows: ScanRow[], start: { x: number; y: number }, along: { x: number; y: number }, length: number): DetectedWall['gaps'] {
  const n = Math.max(1, Math.ceil(length / COLUMN));
  // How far each row's points leave each column clear: a scan has a point every few centimeters, so a column
  // counts as filled when one is within half the smallest opening worth having.
  const seen: number[][] = [];
  const filled = rows.map(({ points }) => {
    const ts: number[] = [];
    for (let i = 0; i < points.length; i += 2) {
      const x = points[i]! - start.x, y = points[i + 1]! - start.y;
      if (Math.abs(y * along.x - x * along.y) > FILLED) continue;
      const t = x * along.x + y * along.y;
      if (t > -NARROWEST && t < length + NARROWEST) ts.push(t);
    }
    ts.sort((p, q) => p - q);
    seen.push(ts);
    const row = new Uint8Array(n);
    const fill = (a: number, b: number) => {
      for (let c = Math.max(0, Math.floor(a / COLUMN)); c < Math.min(n, Math.ceil(b / COLUMN)); c++) row[c] = 1;
    };
    for (let i = 0; i < ts.length; i++) {
      fill(ts[i]! - 0.02, ts[i]! + 0.02);
      if (i && ts[i]! - ts[i - 1]! <= NARROWEST) fill(ts[i - 1]!, ts[i]!);
    }
    return row;
  });
  const low = rows.map((_, i) => i).filter((i) => rows[i]!.y <= CLEAR_TO);
  // A sill, a baseboard or a stray bump at the edge does not close it.
  const clear = (c: number) => low.filter((i) => filled[i]![c]).length <= low.length * 0.15;
  const out: DetectedWall['gaps'] = [];
  for (let c = 0; c < n; c++) {
    if (!clear(c)) continue;
    let end = c;
    while (end + 1 < n && clear(end + 1)) end++;
    if ((end + 1 - c) * COLUMN > NARROWEST) {
      // The header over it: the first height at which most of it is wall again.
      const over = rows.findIndex((row, i) => {
        let hit = 0;
        for (let k = c; k <= end; k++) hit += filled[i]![k]!;
        return row.y > CLEAR_TO && hit > (end + 1 - c) / 2;
      });
      const top = over < 0 ? null : over ? (rows[over]!.y + rows[over - 1]!.y) / 2 : rows[over]!.y;
      // Its sides are where each height's points stop, half a point spacing on; the middle one of them all.
      const at = ((c + end + 1) / 2) * COLUMN;
      const side = (pick: (ts: number[]) => number | undefined, edge: number) => {
        const all = low.map((i) => pick(seen[i]!)).filter((t): t is number => t !== undefined && Math.abs(t - edge) < 0.15).sort((p, q) => p - q);
        return all.length ? all[Math.floor(all.length / 2)]! : edge;
      };
      const from = side((ts) => ts.filter((t) => t < at).at(-1), c * COLUMN) + 0.02, to = side((ts) => ts.find((t) => t > at), (end + 1) * COLUMN) - 0.02;
      out.push({ from: Math.max(0, from), to: Math.min(length, to), top });
    }
    c = end;
  }
  return out;
}

/** The doorway-sized gap of a wall at a spot along it (meters from a), if any. */
export function doorwayAt(wall: DetectedWall, along: number, minWidth = 0.55, maxWidth = 3): DetectedWall['gaps'][number] | null {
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
