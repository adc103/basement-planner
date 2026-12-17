import type { Plan, Wall } from './plan.js';
import { footprintFacePoint } from './wallGeometry.js';
import type { Vec2 } from './geom2d.js';
import type { WallFootprint } from './wallGeometry.js';

/** A point on a wall face: u along the wall from node a, v up from the floor (inches). */
export type FacePoint = { u: number; v: number };
export function wallHoles(plan: Plan, w: Wall): FacePoint[][] {
  const holes: FacePoint[][] = plan.openings.filter(o => o.wallId === w.id).map(o => {
    const l = o.offset - o.width / 2, r = l + o.width, v = o.sill, h = v + o.height;
    return [{u:l,v}, {u:r,v}, {u:r,v:h}, {u:l,v:h}];
  });
  if (w.kind === 'existing')
    for (const cut of plan.cutouts) if (cut.wallId === w.id) holes.push(cut.points);
  return holes;
}

/** One vertex of the output: a plan point and a height (inches). */
export type HoleVertex = { p: Vec2; h: number; holeIndex?: number };

/** All aperture consumers use this unoffset face coordinate. */
export function holeFaceVertex(fp: WallFootprint, q: FacePoint, side: number): HoleVertex {
  return { p: footprintFacePoint(fp, q.u, side), h: q.v };
}
export function holeOutlineSegments(
  fp: WallFootprint,
  points: readonly FacePoint[],
  through = false,
): [HoleVertex, HoleVertex][] {
  const out: [HoleVertex, HoleVertex][] = [];
  for (let i = 0; i < points.length; i++) {
    const p = points[i],
      q = points[(i + 1) % points.length];
    for (const side of [-1, 1]) out.push([holeFaceVertex(fp, p, side), holeFaceVertex(fp, q, side)]);
    if (through) out.push([holeFaceVertex(fp, p, -1), holeFaceVertex(fp, p, 1)]);
  }
  return out;
}

/**
 * Solid wall with holes of any shape through it (cut-outs, doors, windows),
 * as a triangle list. Each face (left and right) is the rectangle
 * [0, length] x [0, height] minus the holes; the holes get their sides
 * through the wall's thickness; the top and the two ends are closed.
 *
 * The faces are split into horizontal bands at every hole corner. Inside a
 * band every hole edge is a straight line from bottom to top, so the solid
 * part is a row of trapezoids between the holes' crossings. Overlapping holes
 * are joined (their intervals are merged).
 */
export function holedWallTriangles(fp: WallFootprint, height: number, holes: FacePoint[][]): HoleVertex[] {
  const L = fp.length;
  const H = height;
  const clipped = holes.map((h) => (h.length < 3 ? [] : h.map((q) => ({ u: clamp(q.u, 0, L), v: clamp(q.v, 0, H) }))));
  const out: HoleVertex[] = [];
  const at = (side: 1 | -1, u: number): Vec2 => footprintFacePoint(fp, u, side);
  const quad = (side: 1 | -1, a: FacePoint, b: FacePoint, c: FacePoint, d: FacePoint) => {
    // a b c d counter-clockwise seen from that face's outside.
    const v = (q: FacePoint) => holeFaceVertex(fp, q, side);
    if (side === 1) out.push(v(a), v(b), v(c), v(a), v(c), v(d));
    else out.push(v(a), v(c), v(b), v(a), v(d), v(c));
  };

  // Band edges: the floor, the top and every hole corner height.
  const cuts = [...new Set([0, H, ...clipped.flatMap((h) => h.map((q) => q.v))])].sort((x, y) => x - y);
  for (let k = 0; k + 1 < cuts.length; k++) {
    const v0 = cuts[k]!;
    const v1 = cuts[k + 1]!;
    if (v1 - v0 < 1e-6) continue;
    const lo = solidAt(clipped, L, v0 + (v1 - v0) * 1e-4);
    const hi = solidAt(clipped, L, v1 - (v1 - v0) * 1e-4);
    // The same number of pieces at the bottom and top of a band: pair them up.
    // (They only differ where overlapping holes cross inside a band; then use
    // the middle of the band for both, a small error in a rare case.)
    const [bot, top] =
      lo.length === hi.length ? [lo, hi] : [solidAt(clipped, L, (v0 + v1) / 2), solidAt(clipped, L, (v0 + v1) / 2)];
    for (let i = 0; i < bot.length; i++) {
      const [lo0, lo1] = bot[i]!,
        [hi0, hi1] = top[i]!;
      // Extrapolate topology samples to exact band endpoints: no sloped-edge gap.
      const f = lo.length === hi.length ? 1e-4 / (1 - 2e-4) : 0;
      const b0 = clamp(lo0 - (hi0 - lo0) * f, 0, L),
        b1 = clamp(lo1 - (hi1 - lo1) * f, 0, L);
      const t0 = clamp(hi0 + (hi0 - lo0) * f, 0, L),
        t1 = clamp(hi1 + (hi1 - lo1) * f, 0, L);
      for (const side of [1, -1] as const)
        quad(side, { u: b0, v: v0 }, { u: b1, v: v0 }, { u: t1, v: v1 }, { u: t0, v: v1 });
    }
  }
  // The holes' sides, through the wall.
  for (let holeIndex = 0; holeIndex < clipped.length; holeIndex++) {
    const h = clipped[holeIndex]!;
    const ccw = area(h) > 0;
    for (let i = 0; i < h.length; i++) {
      const p = h[ccw ? i : (i + 1) % h.length]!;
      const q = h[ccw ? (i + 1) % h.length : i]!;
      const pl = { ...holeFaceVertex(fp, p, 1), holeIndex };
      const ql = { ...holeFaceVertex(fp, q, 1), holeIndex };
      const pr = { ...holeFaceVertex(fp, p, -1), holeIndex };
      const qr = { ...holeFaceVertex(fp, q, -1), holeIndex };
      out.push(pl, qr, ql, pl, pr, qr);
    }
  }
  // Top (where no hole reaches it) and the two ends.
  for (const [u0, u1] of solidAt(clipped, L, H - 1e-4)) {
    const a = { p: at(1, u0), h: H };
    const b = { p: at(1, u1), h: H };
    const c = { p: at(-1, u1), h: H };
    const d = { p: at(-1, u0), h: H };
    out.push(a, c, b, a, d, c);
  }
  for (const [u, s] of [
    [0, -1],
    [L, 1],
  ] as const) {
    const l0 = { p: at(1, u), h: 0 };
    const l1 = { p: at(1, u), h: H };
    const r0 = { p: at(-1, u), h: 0 };
    const r1 = { p: at(-1, u), h: H };
    if (s > 0) out.push(l0, r0, r1, l0, r1, l1);
    else out.push(l0, r1, r0, l0, l1, r1);
  }
  return out;
}

/** The solid intervals [u0, u1] of the wall face at height v. */
export function solidAt(holes: FacePoint[][], L: number, v: number): [number, number][] {
  const covered: [number, number][] = [];
  for (const h of holes) {
    const xs: number[] = [];
    for (let i = 0; i < h.length; i++) {
      const p = h[i]!;
      const q = h[(i + 1) % h.length]!;
      if ((p.v <= v && q.v > v) || (q.v <= v && p.v > v)) xs.push(p.u + ((v - p.v) / (q.v - p.v)) * (q.u - p.u));
    }
    xs.sort((x, y) => x - y);
    for (let i = 0; i + 1 < xs.length; i += 2) covered.push([xs[i]!, xs[i + 1]!]);
  }
  covered.sort((x, y) => x[0] - y[0]);
  const solid: [number, number][] = [];
  let cursor = 0;
  for (const [c0, c1] of covered) {
    if (c0 > cursor + 1e-6) solid.push([cursor, Math.min(c0, L)]);
    cursor = Math.max(cursor, c1);
  }
  if (cursor < L - 1e-6) solid.push([cursor, L]);
  return solid;
}

function area(h: FacePoint[]): number {
  let a = 0;
  for (let i = 0; i < h.length; i++) {
    const p = h[i]!;
    const q = h[(i + 1) % h.length]!;
    a += p.u * q.v - q.u * p.v;
  }
  return a / 2;
}

const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));
