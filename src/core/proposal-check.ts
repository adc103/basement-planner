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
      return {
        wall: w,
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
    if (walls.some(({ wall, poly }) => f.z < wall.height && overlaps(foot, poly, 1)))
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
