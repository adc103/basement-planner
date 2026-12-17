import type { Vec2 } from './geom2d.js';
import { planToWorld, type PlanTransform } from './alignment.js';
import { INCH_M } from './units.js';
import type { WallPrism } from './wallGeometry.js';

/** Signed area (positive = counter-clockwise in plan space). */
function signedArea(poly: Vec2[]): number {
  let a = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i];
    const q = poly[(i + 1) % poly.length];
    a += p.x * q.y - q.x * p.y;
  }
  return a / 2;
}

function pointInTri(p: Vec2, a: Vec2, b: Vec2, c: Vec2): boolean {
  const d1 = (p.x - b.x) * (a.y - b.y) - (a.x - b.x) * (p.y - b.y);
  const d2 = (p.x - c.x) * (b.y - c.y) - (b.x - c.x) * (p.y - c.y);
  const d3 = (p.x - a.x) * (c.y - a.y) - (c.x - a.x) * (p.y - a.y);
  const neg = d1 < 0 || d2 < 0 || d3 < 0;
  const pos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(neg && pos);
}

/**
 * Ear-clipping triangulation of a simple polygon. Returns index triples into
 * `poly`, wound counter-clockwise in plan space.
 */
export function triangulate(poly: Vec2[]): [number, number, number][] {
  const n = poly.length;
  if (n < 3) return [];
  const idx = Array.from({ length: n }, (_, i) => i);
  if (signedArea(poly) < 0) idx.reverse();
  const tris: [number, number, number][] = [];
  let guard = 0;
  while (idx.length > 3 && guard++ < 1000) {
    let clipped = false;
    for (let i = 0; i < idx.length; i++) {
      const ia = idx[(i + idx.length - 1) % idx.length];
      const ib = idx[i];
      const ic = idx[(i + 1) % idx.length];
      const a = poly[ia];
      const b = poly[ib];
      const c = poly[ic];
      const convex = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x) > 1e-9;
      if (!convex) continue;
      let blocked = false;
      for (const j of idx) {
        if (j === ia || j === ib || j === ic) continue;
        if (pointInTri(poly[j], a, b, c)) {
          blocked = true;
          break;
        }
      }
      if (blocked) continue;
      tris.push([ia, ib, ic]);
      idx.splice(i, 1);
      clipped = true;
      break;
    }
    if (!clipped) break; // degenerate polygon: stop rather than loop
  }
  if (idx.length === 3) tris.push([idx[0], idx[1], idx[2]]);
  return tris;
}

/**
 * World-space triangle soup (x, y, z per vertex, y up, meters) for wall
 * prisms. Faces point outward so back-face culling works.
 */
export function prismPositions(prisms: WallPrism[], t: PlanTransform, floorY = 0, ranges?: Map<string, [number, number]>): Float32Array {
  const out: number[] = [];
  const push = (p: { x: number; z: number }, h: number) => out.push(p.x, floorY + h * INCH_M, p.z);
  for (const pr of prisms) {
    const start = out.length;
    const poly = signedArea(pr.poly) < 0 ? [...pr.poly].reverse() : pr.poly;
    const w = poly.map((p) => planToWorld(t, p));
    // Plan (x, y) maps to world (x, z): counter-clockwise in plan is clockwise
    // seen from above in world space, so the top cap uses the reversed order.
    for (const [a, b, c] of triangulate(poly)) {
      push(w[a], pr.z1);
      push(w[c], pr.z1);
      push(w[b], pr.z1);
      push(w[a], pr.z0);
      push(w[b], pr.z0);
      push(w[c], pr.z0);
    }
    for (let i = 0; i < w.length; i++) {
      const p = w[i];
      const q = w[(i + 1) % w.length];
      push(p, pr.z0);
      push(p, pr.z1);
      push(q, pr.z1);
      push(p, pr.z0);
      push(q, pr.z1);
      push(q, pr.z0);
    }
    if (ranges) {
      const prior = ranges.get(pr.wallId);
      if (prior) prior[1] = out.length;
      else ranges.set(pr.wallId, [start, out.length]);
    }
  }
  return new Float32Array(out);
}

/** Outline segments (pairs of points) for the visible edges of each prism. */
export function prismEdges(prisms: WallPrism[], t: PlanTransform, floorY = 0, ranges?: Map<string, [number, number]>): Float32Array {
  const out: number[] = [];
  const push = (p: { x: number; z: number }, h: number) => out.push(p.x, floorY + h * INCH_M, p.z);
  for (const pr of prisms) {
    const start = out.length;
    const w = pr.poly.map((p) => planToWorld(t, p));
    for (let i = 0; i < w.length; i++) {
      const p = w[i];
      const q = w[(i + 1) % w.length];
      push(p, pr.z1);
      push(q, pr.z1);
      push(p, pr.z0);
      push(q, pr.z0);
      push(p, pr.z0);
      push(p, pr.z1);
    }
    if (ranges) {
      const prior = ranges.get(pr.wallId);
      if (prior) prior[1] = out.length;
      else ranges.set(pr.wallId, [start, out.length]);
    }
  }
  return new Float32Array(out);
}
