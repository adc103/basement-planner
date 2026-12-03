import { worldToPlan, type PlanTransform } from './alignment.js';
import { wallEnds } from './ops.js';
import type { Opening, Plan, Wall } from './plan.js';
import { INCH_M } from './units.js';

export interface Ray3 {
  origin: { x: number; y: number; z: number };
  /** Unit direction. */
  dir: { x: number; y: number; z: number };
}

export interface WallPick {
  wall: Wall;
  /** Distance along the ray, meters. */
  distance: number;
  /** Position along the wall from end a, inches. */
  along: number;
  /** Height of the hit above the floor, inches. */
  height: number;
  /** Wall length, inches. */
  length: number;
  /** Opening under the hit, if any. */
  opening?: Opening;
}

export interface NodePick {
  nodeId: string;
  /** Distance from the ray to the corner post, meters. */
  miss: number;
  distance: number;
}

/**
 * The wall the ray hits first. Each wall is treated as a vertical slab
 * through its centerline, thickened by half its thickness so grazing rays
 * still count. Plan in inches, ray in room meters.
 */
export function pickWall(plan: Plan, t: PlanTransform, ray: Ray3, maxDistance = 20): WallPick | null {
  let best: WallPick | null = null;
  // Work in plan space: convert the ray origin and a second point.
  const o = worldToPlan(t, { x: ray.origin.x, z: ray.origin.z });
  const f = worldToPlan(t, { x: ray.origin.x + ray.dir.x, z: ray.origin.z + ray.dir.z });
  const dx = f.x - o.x; // inches per meter of ray travel
  const dy = f.y - o.y;
  for (const wall of plan.walls) {
    if (wall.demolish) continue;
    const { a, b } = wallEnds(plan, wall);
    const ex = b.x - a.x;
    const ey = b.y - a.y;
    const length = Math.hypot(ex, ey);
    if (length < 1e-6) continue;
    const ux = ex / length;
    const uy = ey / length;
    // Normal of the wall's centerline.
    const nx = -uy;
    const ny = ux;
    const denom = dx * nx + dy * ny;
    const half = wall.thickness / 2;
    // Distance (meters along the ray) to each face; take the nearer face.
    const candidates: number[] = [];
    if (Math.abs(denom) > 1e-9) {
      const off = (o.x - a.x) * nx + (o.y - a.y) * ny;
      for (const face of [half, -half]) candidates.push((face - off) / denom);
    }
    for (const s of candidates) {
      if (s <= 0 || s > maxDistance) continue;
      const px = o.x + dx * s;
      const py = o.y + dy * s;
      const along = (px - a.x) * ux + (py - a.y) * uy;
      if (along < -half || along > length + half) continue;
      const height = (ray.origin.y + ray.dir.y * s) / INCH_M;
      if (height < 0 || height > wall.height) continue;
      if (!best || s < best.distance) {
        const clamped = Math.min(length, Math.max(0, along));
        const opening = plan.openings.find(
          (op) =>
            op.wallId === wall.id &&
            Math.abs(op.offset - clamped) <= op.width / 2 &&
            height >= op.sill &&
            height <= op.sill + op.height,
        );
        best = { wall, distance: s, along: clamped, height, length, opening };
      }
    }
  }
  return best;
}

/**
 * The wall corner (node) closest to the ray, treating each corner as a
 * vertical post from the floor to the tallest wall meeting there.
 */
export function pickNode(plan: Plan, t: PlanTransform, ray: Ray3, tolerance = 0.08): NodePick | null {
  const o = worldToPlan(t, { x: ray.origin.x, z: ray.origin.z });
  const f = worldToPlan(t, { x: ray.origin.x + ray.dir.x, z: ray.origin.z + ray.dir.z });
  const dx = (f.x - o.x) * INCH_M; // meters of plan travel per meter of ray
  const dy = (f.y - o.y) * INCH_M;
  const horiz = dx * dx + dy * dy;
  let best: NodePick | null = null;
  for (const node of plan.nodes) {
    const walls = plan.walls.filter((w) => w.a === node.id || w.b === node.id);
    if (!walls.length) continue;
    const top = Math.max(...walls.map((w) => w.height)) * INCH_M;
    const px = (node.x - o.x) * INCH_M;
    const py = (node.y - o.y) * INCH_M;
    // Closest approach of the ray's floor projection to the post.
    const s = horiz > 1e-12 ? (px * dx + py * dy) / horiz : 0;
    if (s <= 0) continue;
    const h = ray.origin.y + ray.dir.y * s;
    if (h < -tolerance || h > top + tolerance) continue;
    const miss = Math.hypot(dx * s - px, dy * s - py);
    if (miss > tolerance) continue;
    if (!best || miss < best.miss) best = { nodeId: node.id, miss, distance: s };
  }
  return best;
}

type P3 = { x: number; y: number; z: number };

/**
 * Closest approach between a ray and a 3D segment (room meters): how far the
 * ray misses it, and how far along the ray that happens. Used to pick thin
 * things like measurement lines.
 */
export function raySegmentMiss(ray: Ray3, a: P3, b: P3): { miss: number; distance: number } {
  const u = ray.dir;
  const v = { x: b.x - a.x, y: b.y - a.y, z: b.z - a.z };
  const w = { x: ray.origin.x - a.x, y: ray.origin.y - a.y, z: ray.origin.z - a.z };
  const dot = (p: P3, q: P3) => p.x * q.x + p.y * q.y + p.z * q.z;
  const A = dot(u, u);
  const B = dot(u, v);
  const C = dot(v, v);
  const D = dot(u, w);
  const E = dot(v, w);
  const den = A * C - B * B;
  let s = den > 1e-9 ? (B * E - C * D) / den : 0; // along ray
  let t = den > 1e-9 ? (A * E - B * D) / den : C > 0 ? E / C : 0; // along segment
  t = Math.min(1, Math.max(0, t));
  s = Math.max(0, (B * t - D) / A);
  const px = ray.origin.x + u.x * s - (a.x + v.x * t);
  const py = ray.origin.y + u.y * s - (a.y + v.y * t);
  const pz = ray.origin.z + u.z * s - (a.z + v.z * t);
  return { miss: Math.hypot(px, py, pz), distance: s };
}
