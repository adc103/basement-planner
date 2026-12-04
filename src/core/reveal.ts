import { wallEnds } from './ops.js';
import type { Plan, Wall } from './plan.js';

/**
 * Places where the plan takes away real structure, so the photo scan should
 * show what is behind: a real wall marked to be removed, a new door or
 * opening cut into a real wall, and a cut-out of any shape drawn on one.
 *
 * Each is an outline on the wall's face, pushed through the wall's thickness:
 * u inches along the wall from its node a, v inches up from the floor.
 */
export interface RevealShape {
  /** What made it, for labels and tests. */
  why: 'removed' | 'opening' | 'cutout';
  wallId: string;
  /** Wall's node a on the floor plan, inches, and the wall's direction, radians. */
  ax: number;
  ay: number;
  angle: number;
  /** Through the wall, inches (traced thickness plus slack on both sides). */
  depth: number;
  outline: { u: number; v: number }[];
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

const rect = (u0: number, u1: number, v0: number, v1: number) => [
  { u: u0, v: v0 },
  { u: u1, v: v0 },
  { u: u1, v: v1 },
  { u: u0, v: v1 },
];

export function revealShapes(plan: Plan): RevealShape[] {
  const out: RevealShape[] = [];
  for (const w of plan.walls) {
    if (!isRealWall(w)) continue;
    let ends: { a: { x: number; y: number }; b: { x: number; y: number } };
    try {
      ends = wallEnds(plan, w);
    } catch {
      continue;
    }
    const len = Math.hypot(ends.b.x - ends.a.x, ends.b.y - ends.a.y);
    if (len < 1) continue;
    const base = { wallId: w.id, ax: ends.a.x, ay: ends.a.y, angle: Math.atan2(ends.b.y - ends.a.y, ends.b.x - ends.a.x), depth: w.thickness + 2 * REVEAL_SLACK_IN };
    if (w.demolish) {
      // The whole wall goes; its doors and cut-outs go with it.
      out.push({ ...base, why: 'removed', outline: rect(0, len, 0, w.height) });
      continue;
    }
    for (const o of plan.openings) {
      if (o.wallId !== w.id || o.kind !== 'new') continue;
      const from = Math.max(0, o.offset - o.width / 2);
      const to = Math.min(len, o.offset + o.width / 2);
      const top = Math.min(o.sill + o.height, w.height);
      if (to - from < 1 || top - o.sill < 1) continue;
      out.push({ ...base, why: 'opening', outline: rect(from, to, o.sill, top) });
    }
    for (const c of plan.cutouts) {
      if (c.wallId !== w.id) continue;
      out.push({ ...base, why: 'cutout', outline: c.points.map((p) => ({ u: p.u, v: p.v })) });
    }
  }
  return out;
}

/** Bounding box of an outline. */
export function outlineBounds(outline: { u: number; v: number }[]): { u0: number; u1: number; v0: number; v1: number } {
  let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
  for (const p of outline) {
    u0 = Math.min(u0, p.u);
    u1 = Math.max(u1, p.u);
    v0 = Math.min(v0, p.v);
    v1 = Math.max(v1, p.v);
  }
  return { u0, u1, v0, v1 };
}

/** The outline counter-clockwise (u right, v up), so a prism built from it faces outward. */
export function ccw(outline: { u: number; v: number }[]): { u: number; v: number }[] {
  let a = 0;
  for (let i = 0; i < outline.length; i++) {
    const p = outline[i]!;
    const q = outline[(i + 1) % outline.length]!;
    a += p.u * q.v - q.u * p.v;
  }
  return a < 0 ? [...outline].reverse() : outline;
}
