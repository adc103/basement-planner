import { insideOutline } from './wallFace.js';
import { fixtureFootprint, fixtureTop } from './fixtures.js';
import { IDENTITY, planToWorld, worldToPlan, type PlanTransform } from './alignment.js';
import { nodeById } from './ops.js';
import type { Fixture, Measure, Opening, Plan, Wall } from './plan.js';
import { INCH_M } from './units.js';

export interface Ray3 {
  origin: { x: number; y: number; z: number };
  /** Unit direction. */
  dir: { x: number; y: number; z: number };
}

interface SurfacePick {
  wall?: Wall;
  fixture?: Fixture;
  distance: number;
  normal: Ray3['dir'];
}

function worldNormal(transform: PlanTransform, x: number, y: number, z: number): Ray3['dir'] {
  const c = Math.cos(transform.theta), s = Math.sin(transform.theta);
  return { x: x * c - z * s, y, z: x * s + z * c };
}

export interface WallPick extends SurfacePick {
  wall: Wall;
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
export function pickWall(plan: Plan, t: PlanTransform, ray: Ray3, maxDistance = 20, includeRemoved = false, surfaceOnly?: (wall: Wall) => boolean): WallPick | null {
  // Transform the direction directly. Keep candidates scalar until the winner
  // is known: this runs on every pointer frame, including on large scans.
  const cos = Math.cos(t.theta), sin = Math.sin(t.theta);
  const ox = ray.origin.x - t.tx, oz = ray.origin.z - t.tz;
  const x = (cos * ox + sin * oz) / INCH_M;
  const y = (-sin * ox + cos * oz) / INCH_M;
  const dx = (cos * ray.dir.x + sin * ray.dir.z) / INCH_M;
  const dy = (-sin * ray.dir.x + cos * ray.dir.z) / INCH_M;
  let picked: Wall | undefined, op: Opening | undefined;
  let distance = maxDistance, u = 0, v = 0, span = 0, normalX = 0, normalZ = 0;
  for (const wall of plan.walls) {
    if ((wall.demolish && !includeRemoved) || (surfaceOnly && !surfaceOnly(wall))) continue;
    const a = nodeById(plan, wall.a), b = nodeById(plan, wall.b);
    if (!a || !b) continue;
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
    if (Math.abs(denom) <= 1e-9) continue;
    const off = (x - a.x) * nx + (y - a.y) * ny;
    for (let side = 1; side >= -1; side -= 2) {
      const s = (half * side - off) / denom;
      if (s <= 0 || s > distance || (picked && s === distance)) continue;
      const along = (x + dx * s - a.x) * ux + (y + dy * s - a.y) * uy;
      if (along < -half || along > length + half) continue;
      const height = (ray.origin.y + ray.dir.y * s) / INCH_M;
      if (height < 0 || height > wall.height) continue;
      const clamped = Math.min(length, Math.max(0, along));
      let opening: Opening | undefined;
      for (const item of plan.openings) {
        if (item.wallId === wall.id && Math.abs(item.offset - clamped) <= item.width / 2 &&
            height >= item.sill && height <= item.sill + item.height) {
          opening = item;
          break;
        }
      }
      if (surfaceOnly && (opening || plan.cutouts.some(cut => cut.wallId === wall.id &&
          insideOutline({ u: clamped, v: height }, cut.points)))) continue;
      picked = wall;
      op = opening;
      distance = s;
      u = clamped;
      v = height;
      span = length;
      normalX = nx * side;
      normalZ = ny * side;
    }
  }
  return picked ? { wall: picked, distance, normal: worldNormal(t, normalX, 0, normalZ),
    along: u, height: v, length: span, opening: op } : null;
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

/**
 * The fixture whose volume the ray enters first (from below or the side), with
 * the distance along the ray in meters.
 */
export type FixturePick = SurfacePick & { fixture: Fixture };

export function pickFixture(plan: Plan, t: PlanTransform, ray: Ray3, maxDistance = 15, accepts: (f: Fixture) => boolean = (f) => f.shape !== 'point'): FixturePick | null {
  const o = worldToPlan(t, { x: ray.origin.x, z: ray.origin.z });
  const f = worldToPlan(t, { x: ray.origin.x + ray.dir.x, z: ray.origin.z + ray.dir.z });
  const dx = f.x - o.x;
  const dy = f.y - o.y;
  let best: FixturePick | null = null;
  for (const f of plan.fixtures) {
    if (!accepts(f)) continue;
    const poly = fixtureFootprint(plan, f);
    if (poly.length < 3) continue;
    const z0 = f.z * INCH_M;
    const z1 = fixtureTop(plan, f) * INCH_M;
    // Clip the ray against the box: its height slab, then each footprint edge (convex footprint).
    let t0 = 0;
    let t1 = maxDistance;
    let nx0 = 0, ny0 = 0, nz0 = 0;
    if (Math.abs(ray.dir.y) < 1e-9) {
      if (ray.origin.y < z0 || ray.origin.y > z1) continue;
    } else {
      const a = (z0 - ray.origin.y) / ray.dir.y;
      const b = (z1 - ray.origin.y) / ray.dir.y;
      if (Math.min(a, b) > t0) {
        t0 = Math.min(a, b);
        ny0 = a < b ? -1 : 1;
      }
      t1 = Math.min(t1, Math.max(a, b));
    }
    const ccw = signedArea2(poly) > 0;
    for (let i = 0; i < poly.length && t0 <= t1; i++) {
      const p = poly[i];
      const q = poly[(i + 1) % poly.length];
      // Inward normal of edge p->q.
      let nx = -(q.y - p.y);
      let ny = q.x - p.x;
      if (!ccw) {
        nx = -nx;
        ny = -ny;
      }
      const num = (o.x - p.x) * nx + (o.y - p.y) * ny; // >= 0 inside
      const den = dx * nx + dy * ny;
      if (Math.abs(den) < 1e-12) {
        if (num < 0) t1 = -1;
        continue;
      }
      const tt = -num / den;
      if (den > 0) {
        if (tt > t0) {
          t0 = tt;
          const length = Math.hypot(nx, ny);
          nx0 = -nx / length;
          ny0 = 0;
          nz0 = -ny / length;
        }
      } else t1 = Math.min(t1, tt);
    }
    if (t0 <= t1 && t0 > 0 && (!best || t0 < best.distance)) best = { fixture: f, distance: t0, normal: worldNormal(t, nx0, ny0, nz0) };
  }
  return best;
}

/** Nearest visible designed surface. Real-room hit testing is the caller's fallback. */
export function pickDesignSurface(plan: Plan, transform: PlanTransform, ray: Ray3, plannedWalls: boolean, acceptsFixture: (f: Fixture) => boolean): SurfacePick | null {
  const wall = plannedWalls ? pickWall(plan, transform, ray, 15, false, (w) => w.kind === 'new') : null;
  return pickFixture(plan, transform, ray, wall?.distance ?? 15, acceptsFixture) ?? wall;
}

/** Fallback when the headset provides no physical-surface hit. Real and
 * planned solid wall faces block a floor mark, even when their overlay is hidden. */
export function pickRecordedMarkSurface(plan: Plan, transform: PlanTransform, ray: Ray3, planned = true): SurfacePick | null {
  const floorDistance = ray.dir.y < -0.0001 ? -ray.origin.y / ray.dir.y : Infinity;
  const wall = pickWall(plan, transform, ray, Math.min(15, floorDistance > 0 ? floorDistance : 15), false, planned ? () => true : (w) => w.kind === 'existing');
  if (wall) return wall;
  return floorDistance > 0 && floorDistance <= 15 ? { distance: floorDistance, normal: { x: 0, y: 1, z: 0 } } : null;
}

/** A mark and its subject come from the same nearest visible surface.
 * Physical walls still block when their outline layer is off. */
export function pickMarkTarget(plan: Plan, transform: PlanTransform, ray: Ray3, planned: boolean,
  accepts: (fixture: Fixture) => boolean): SurfacePick | null {
  const surface = pickRecordedMarkSurface(plan, transform, ray, planned);
  return pickFixture(plan, transform, ray, surface?.distance ?? 15, accepts) ?? surface;
}

/** Clamp a floor-plane stroke to the nearest solid wall face, in plan inches.
 * A small inset keeps the next continued sample from starting inside the wall.
 * Open doorways and demolished walls do not block it. */
export function clampFloorMark(plan:Plan,from:{x:number;y:number},to:{x:number;y:number},planned=true):{x:number;y:number}{
  const dx=to.x-from.x,dy=to.y-from.y,length=Math.hypot(dx,dy);
  if(length<1e-6)return to;
  const hit=pickWall(plan,IDENTITY,{origin:{x:from.x*INCH_M,y:.5*INCH_M,z:from.y*INCH_M},dir:{x:dx/length,y:0,z:dy/length}},length*INCH_M,false,planned ? ()=>true : w=>w.kind==='existing');
  if(!hit)return to;
  const t=Math.max(0,hit.distance/INCH_M-.15)/length;
  return {x:from.x+dx*t,y:from.y+dy*t};
}

export function pickMeasure(plan: Plan, transform: PlanTransform, ray: Ray3, maxDistance = 15) {
  let best: { measure: Measure; miss: number; distance: number } | null = null;
  for (const measure of plan.measures) {
    const a = planToWorld(transform, measure.a);
    const b = planToWorld(transform, measure.b);
    const hit = raySegmentMiss(ray, { ...a, y: measure.a.z * INCH_M }, { ...b, y: measure.b.z * INCH_M });
    if (hit.distance > 0 && hit.distance <= maxDistance && hit.miss < 0.08 && (!best || hit.miss < best.miss)) best = { measure, ...hit };
  }
  return best;
}

function signedArea2(poly: { x: number; y: number }[]): number {
  let a = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i];
    const q = poly[(i + 1) % poly.length];
    a += p.x * q.y - q.x * p.y;
  }
  return a;
}
