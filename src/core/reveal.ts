import { wallEnds } from './ops.js';
import type { Plan, Wall } from './plan.js';

/**
 * Places where the plan takes away real structure, so the photo scan should
 * show what is behind: a real wall marked to be removed, a new door or
 * opening cut into a real wall, and the top of a real wall cut down to a half
 * wall. Each is a box in plan inches, standing on the floor axis.
 */
export interface RevealBox {
  /** What made it, for labels and tests. */
  why: 'removed' | 'opening' | 'half';
  wallId: string;
  /** Centre on the floor plan, inches. */
  cx: number;
  cy: number;
  /** Direction of the box's length on the plan, radians (along the wall). */
  angle: number;
  /** Size along the wall, across it, inches. */
  length: number;
  depth: number;
  /** Bottom and top above the floor, inches. */
  y0: number;
  y1: number;
}

/**
 * Real walls are traced on the face you can see, and their true thickness is
 * a guess, so a reveal reaches this far past the traced thickness on each side.
 * It hides the wall's own surface in the scan without eating the room beyond.
 */
export const REVEAL_SLACK_IN = 2;

export function isRealWall(w: Wall): boolean {
  return w.kind === 'existing';
}

export function revealBoxes(plan: Plan): RevealBox[] {
  const out: RevealBox[] = [];
  for (const w of plan.walls) {
    if (!isRealWall(w)) continue;
    let ends: { a: { x: number; y: number }; b: { x: number; y: number } };
    try {
      ends = wallEnds(plan, w);
    } catch {
      continue;
    }
    const dx = ends.b.x - ends.a.x;
    const dy = ends.b.y - ends.a.y;
    const len = Math.hypot(dx, dy);
    if (len < 1) continue;
    const ux = dx / len;
    const uy = dy / len;
    const angle = Math.atan2(dy, dx);
    const depth = w.thickness + 2 * REVEAL_SLACK_IN;
    const box = (why: RevealBox['why'], from: number, to: number, y0: number, y1: number): RevealBox => {
      const mid = (from + to) / 2;
      return { why, wallId: w.id, cx: ends.a.x + ux * mid, cy: ends.a.y + uy * mid, angle, length: to - from, depth, y0, y1 };
    };
    if (w.demolish) {
      // The whole wall goes; its doors go with it.
      out.push(box('removed', 0, len, 0, w.height));
      continue;
    }
    if (w.cutHeight != null && w.cutHeight < w.height) out.push(box('half', 0, len, w.cutHeight, w.height));
    for (const o of plan.openings) {
      if (o.wallId !== w.id || o.kind !== 'new') continue;
      const from = Math.max(0, o.offset - o.width / 2);
      const to = Math.min(len, o.offset + o.width / 2);
      const top = Math.min(o.sill + o.height, w.cutHeight ?? w.height);
      if (to - from < 1 || top - o.sill < 1) continue;
      out.push(box('opening', from, to, o.sill, top));
    }
  }
  return out;
}
