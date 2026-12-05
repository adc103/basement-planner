import { wallEnds } from './ops.js';
import { newId, type Plan, type WallItem } from './plan.js';
import type { Vec2 } from './geom2d.js';

/** A recognised object's box from the room scan: corners in plan inches with heights above the floor (inches). */
export interface ScanItem {
  label: string;
  corners: Array<{ p: Vec2; z: number }>;
}

/** How far off a wall's face a scanned item may sit and still hang on it, inches. */
const ON_WALL_IN = 8;

/**
 * Hang scanned items (picture frames) on the real wall they are on: the
 * nearest real wall whose face they lie against and along whose length they
 * fall. Items on no wall are left out. Pure: returns new items.
 */
export function attachWallItems(plan: Plan, items: ScanItem[]): WallItem[] {
  const out: WallItem[] = [];
  const real = plan.walls.filter((w) => w.kind === 'existing' && !w.demolish);
  for (const item of items) {
    if (item.corners.length < 2) continue;
    const cx = item.corners.reduce((s, c) => s + c.p.x, 0) / item.corners.length;
    const cy = item.corners.reduce((s, c) => s + c.p.y, 0) / item.corners.length;
    let best: { item: WallItem; off: number } | null = null;
    for (const w of real) {
      let ends: { a: Vec2; b: Vec2 };
      try {
        ends = wallEnds(plan, w);
      } catch {
        continue;
      }
      const len = Math.hypot(ends.b.x - ends.a.x, ends.b.y - ends.a.y);
      if (len < 1) continue;
      const dx = (ends.b.x - ends.a.x) / len;
      const dy = (ends.b.y - ends.a.y) / len;
      const across = (cx - ends.a.x) * -dy + (cy - ends.a.y) * dx;
      const off = Math.abs(Math.abs(across) - w.thickness / 2);
      if (off > ON_WALL_IN) continue;
      const us = item.corners.map((c) => (c.p.x - ends.a.x) * dx + (c.p.y - ends.a.y) * dy);
      const u0 = Math.max(0, Math.min(...us));
      const u1 = Math.min(len, Math.max(...us));
      if (u1 - u0 < 2) continue;
      const zs = item.corners.map((c) => c.z);
      const v0 = Math.max(0, Math.min(...zs));
      const v1 = Math.min(w.height, Math.max(...zs));
      if (v1 - v0 < 2) continue;
      if (!best || off < best.off)
        best = {
          off,
          item: { id: newId('wi'), wallId: w.id, label: item.label, u0, u1, v0, v1, side: across >= 0 ? 1 : -1, source: 'scan' },
        };
    }
    if (best) out.push(best.item);
  }
  return out;
}

/** Is a raw scan label a picture on a wall? (Space Setup: WALL_ART; WebXR registry: "wall art".) */
export function isWallArtLabel(label: string): boolean {
  const l = label.toLowerCase().replace(/_/g, ' ').trim();
  return l === 'wall art' || l === 'picture' || l === 'picture frame' || l === 'painting';
}
