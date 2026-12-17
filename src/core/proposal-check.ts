import { solidAt, type FacePoint } from './wallHoles.js';
import { fixtureFootprint, fixtureTop } from './fixtures.js';
import { wallEnds } from './ops.js';
import type { Fixture, Plan } from './plan.js';
import { dragClearanceWarning } from './takeoff.js';
import { coveredByHiddenRegion } from './hidden-regions.js';
import type { AIDetectedObject } from './aiContext.js';

type Pt = { x: number; y: number };
/** One problem: a sentence, and the fixture it is about (to point it out in the room; '' for none). */
export type PlanProblem = { text: string; fixtureId: string };

/** Whether two convex polygons overlap by more than `slack` inches (separating axis test). */
function overlaps(a: readonly Pt[], b: readonly Pt[], slack = 0.5): boolean {
  for (const poly of [a, b])
    for (let i = 0; i < poly.length; i++) {
      const p = poly[i]!,
        q = poly[(i + 1) % poly.length]!;
      const nx = q.y - p.y,
        ny = p.x - q.x,
        len = Math.hypot(nx, ny);
      if (len < 1e-9) continue;
      const project = (pts: readonly Pt[]) => pts.map((v) => (v.x * nx + v.y * ny) / len);
      const pa = project(a),
        pb = project(b);
      if (Math.min(...pa) >= Math.max(...pb) - slack || Math.min(...pb) >= Math.max(...pa) - slack) return false;
    }
  return true;
}

// A vertical box collides if its footprint meets any solid part of the
// wall within its height. Split at corners and crossing edges. Within a band
// each edge is linear. Include crossings of the contact span's boundaries
// so a single slice between adjacent events represents the entire band.
function hitsWall(foot: Pt[], low: number, high: number, holes: FacePoint[][], length: number,
  a: Pt, b: Pt, nx: number, ny: number) {
  // Project just the part within the slab. A rotated box may be much
  // wider outside it. Match the existing one-inch lateral tolerance.
  const half = Math.hypot(nx, ny);
  const local = foot.map(p => ({
    u: ((p.x-a.x)*(b.x-a.x) + (p.y-a.y)*(b.y-a.y)) / length,
    n: ((p.y-a.y)*(b.x-a.x) - (p.x-a.x)*(b.y-a.y)) / length,
  }));
  let left = length, right = 0;
  const include = (u: number) => {
    left = Math.min(left,u);
    right = Math.max(right,u);
  };
  for (let i = 0; i < local.length; i++) {
    const p = local[i], q = local[(i+1)%local.length];
    if (Math.abs(p.n) <= half) include(p.u);
    for (const side of [-half,half]) {
      if ((p.n < side) !== (q.n < side)) include(p.u + (q.u-p.u)*(side-p.n)/(q.n-p.n));
    }
  }
  const inset = Math.min(1, (right-left)/4);
  left += inset;
  right -= inset;
  if (right <= left) return false;
  const levels = new Set([low, high]);
  const edges: { hole: FacePoint[]; lo: number; hi: number; slope: number; intercept: number }[] = [];
  for (const hole of holes) {
    for (let i = 0; i < hole.length; i++) {
      const p = hole[i], q = hole[(i + 1) % hole.length];
      if (p.v > low && p.v < high) levels.add(p.v);
      const lo = Math.max(low, Math.min(p.v, q.v)), hi = Math.min(high, Math.max(p.v, q.v));
      if (lo >= hi) continue;
      const slope = (q.u - p.u) / (q.v - p.v), intercept = p.u - slope * p.v;
      if (slope) for (const u of [left,right]) {
        const v = (u-intercept)/slope;
        if (v > lo && v < hi) levels.add(v);
      }
      for (const other of edges) {
        if (other.hole === hole || slope === other.slope) continue;
        const v = (other.intercept - intercept) / (slope - other.slope);
        if (v > lo && v < hi && v > other.lo && v < other.hi) levels.add(v);
      }
      edges.push({hole, lo, hi, slope, intercept});
    }
  }
  const sorted = [...levels].sort((a,b) => a-b);
  for (let i = 1; i < sorted.length; i++) {
    const start = sorted[i-1], end = sorted[i];
    if (end - start < 1e-6) continue;
    const v = (start + end) / 2;
    if (solidAt(holes, length, v).some(([l,r]) => l < right - 1e-6 && r > left + 1e-6)) return true;
  }
  return false;
}

/** Thin things (rugs, mats) may lie under furniture. */
const solid = (f: Fixture) =>
  f.shape === 'box' && f.attachment.kind === 'floor' && f.category !== 'soffit' && f.height >= 2;
const name = (f: Fixture) => (f.label || f.category).toLowerCase();

/**
 * What a proposal would leave wrong with the furniture it adds or moves:
 * overlapping other furniture, running through a wall, blocking a door's
 * swing or narrowing a hallway, and overlapping a real object the headset
 * detected (unless a hidden area covers it, as when moving a real couch).
 * Doors it adds or moves are checked the other way round: whether their swing
 * hits furniture or a wall. Plain sentences, at most four; empty when nothing
 * is wrong. Only checks what the proposal changed.
 */
export function proposalProblems(before: Plan, after: Plan, real: readonly AIDetectedObject[] = []): PlanProblem[] {
  const problems: PlanProblem[] = [];
  const add = (fixtureId: string, text: string) => {
    if (!problems.some((p) => p.text === text)) problems.push({ text, fixtureId });
  };
  const changed = after.fixtures.filter((f) => {
    const old = before.fixtures.find((b) => b.id === f.id);
    return solid(f) && (!old || JSON.stringify(old) !== JSON.stringify(f));
  });
  const walls = after.walls
    .filter((w) => !w.demolish)
    .map((w) => {
      const { a, b } = wallEnds(after, w);
      const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
      const nx = ((a.y - b.y) / len) * (w.thickness / 2),
        ny = ((b.x - a.x) / len) * (w.thickness / 2);
      const holes: FacePoint[][] = after.openings.filter(o => o.wallId === w.id).map(o => {
        const l = o.offset - o.width / 2, r = l + o.width, v = o.sill, h = v + o.height;
        return [{u:l,v}, {u:r,v}, {u:r,v:h}, {u:l,v:h}];
      });
      if (w.kind === 'existing')
        for (const cut of after.cutouts) if (cut.wallId === w.id) holes.push(cut.points);
      return {
        wall: w, holes, a, b, len, nx, ny,
        poly: [
          { x: a.x + nx, y: a.y + ny },
          { x: b.x + nx, y: b.y + ny },
          { x: b.x - nx, y: b.y - ny },
          { x: a.x - nx, y: a.y - ny },
        ],
      };
    });
  // A real piece hidden in the preview (as when it is moved or swapped) no longer takes up its spot.
  const hidden = (f: Fixture) => f.kind === 'real' && after.hiddenRegions.some((r) => r.fixtureId === f.id);
  const reported = new Set<string>();
  for (const f of changed) {
    const foot = fixtureFootprint(after, f);
    const top = fixtureTop(after, f);
    for (const other of after.fixtures) {
      if (other.id === f.id || !solid(other) || hidden(other) || reported.has([other.id, f.id].sort().join())) continue;
      const otherTop = fixtureTop(after, other);
      if (f.z >= otherTop || other.z >= top) continue;
      if (overlaps(foot, fixtureFootprint(after, other))) {
        reported.add([other.id, f.id].sort().join());
        add(f.id, `The ${name(f)} overlaps the ${name(other)}.`);
      }
    }
    for (const object of real) {
      const [cx, cy, cz] = object.center,
        [w, d, h] = object.size;
      if (h < 2 || f.z >= cz + h / 2 || cz - h / 2 >= top) continue;
      if (after.hiddenRegions.some((r) => coveredByHiddenRegion(r, object.center, object.size))) continue;
      const box = [
        { x: cx - w / 2, y: cy - d / 2 },
        { x: cx + w / 2, y: cy - d / 2 },
        { x: cx + w / 2, y: cy + d / 2 },
        { x: cx - w / 2, y: cy + d / 2 },
      ];
      if (overlaps(foot, box, 2))
        add(f.id, `The ${name(f)} overlaps a real ${object.label.toLowerCase()} in the room.`);
    }
    if (walls.some(({ wall, poly, holes, a, b, len, nx, ny }) => {
      if (f.z >= wall.height || top <= 0 || !overlaps(foot, poly, 1)) return false;
      if (!holes.length) return true;
      return hitsWall(foot, Math.max(0,f.z), Math.min(top,wall.height), holes, len, a, b, nx, ny);
    }))
      add(f.id, `The ${name(f)} runs into a wall.`);
    const clearance = dragClearanceWarning(after, 'fixture', f.id);
    if (clearance === 'Door swing blocked') add(f.id, `The ${name(f)} blocks a door's swing.`);
    else if (clearance)
      add(f.id, `The ${name(f)} leaves a tight hallway (${clearance.replace(/^Tight clearance: /, '')}).`);
  }
  for (const door of after.openings) {
    const old = before.openings.find((o) => o.id === door.id);
    if (door.type !== 'door' || (old && JSON.stringify(old) === JSON.stringify(door))) continue;
    // Only this door, so another door's swing is not blamed on it.
    const only = { ...after, openings: [door] };
    const blocker = after.fixtures.find((f) => solid(f) && dragClearanceWarning(only, 'fixture', f.id) === 'Door swing blocked');
    if (blocker) add(blocker.id, `The door's swing hits the ${name(blocker)}.`);
    else if (dragClearanceWarning(only, 'door', door.id) === 'Door swing blocked') add('', "The door's swing hits a wall.");
  }
  return problems.slice(0, 4);
}
