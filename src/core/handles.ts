import { wallEnds } from './ops.js';
import type { Plan } from './plan.js';

/** Height of grab handles above the floor, inches: about waist height. */
export const HANDLE_HEIGHT_IN = 36;

export type Handle =
  | { kind: 'node'; nodeId: string; x: number; y: number; z: number }
  | { kind: 'wall'; wallId: string; x: number; y: number; z: number }
  | { kind: 'door'; openingId: string; wallId: string; x: number; y: number; z: number };

/**
 * The grab handles for a selection (plan inches, z = height): a selected wall
 * gets one at each end (move that corner) and one in the middle (slide the
 * wall); a selected door gets one at its center (slide it along the wall).
 * Nothing else can be dragged, so a stray pinch never moves the plan.
 */
export function handlesFor(plan: Plan, kind: string, id: string): Handle[] {
  if (kind === 'wall') {
    const w = plan.walls.find((x) => x.id === id);
    if (!w) return [];
    const { a, b } = wallEnds(plan, w);
    const z = Math.min(HANDLE_HEIGHT_IN, w.height - 6);
    return [
      { kind: 'node', nodeId: w.a, x: a.x, y: a.y, z },
      { kind: 'node', nodeId: w.b, x: b.x, y: b.y, z },
      { kind: 'wall', wallId: w.id, x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, z },
    ];
  }
  if (kind === 'door') {
    const o = plan.openings.find((x) => x.id === id);
    const w = o && plan.walls.find((x) => x.id === o.wallId);
    if (!o || !w) return [];
    const { a, b } = wallEnds(plan, w);
    const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    const t = o.offset / len;
    return [{ kind: 'door', openingId: o.id, wallId: w.id, x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: Math.min(HANDLE_HEIGHT_IN, o.sill + o.height / 2) }];
  }
  return [];
}

/** Distance between the door's edges and the ends of its wall, inches. */
export function doorClearances(plan: Plan, openingId: string): { fromA: number; fromB: number } | null {
  const o = plan.openings.find((x) => x.id === openingId);
  const w = o && plan.walls.find((x) => x.id === o.wallId);
  if (!o || !w) return null;
  const { a, b } = wallEnds(plan, w);
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  return { fromA: o.offset - o.width / 2, fromB: len - o.offset - o.width / 2 };
}
