import type { Height, Point, RoomSnapshot, Wall } from './room-map.js';

type Horizontal = RoomSnapshot['horizontal'][number];

/** Intersect the actual controller ray with the measured horizontal ceiling.
 * Depth at the crease itself can be a mixed wall/ceiling/foreground pixel. */
export function ceilingRay(origin: Point, direction: Point, y: number, out: Point): number | null {
  if (direction[1] < .15) return null;
  const t = (y - origin[1]) / direction[1];
  if (!(t >= .15 && t <= 6)) return null;
  out[0] = origin[0] + direction[0] * t;
  out[1] = y;
  out[2] = origin[2] + direction[2] * t;
  return t;
}

function near(h: Horizontal, x: number, z: number): boolean {
  for (const p of h.points) if ((p[0] - x) ** 2 + (p[2] - z) ** 2 <= .75 ** 2) return true;
  return false;
}

/** Only a substantial live horizontal patch near the aim can set the height.
 * Prefer the broadest spatial support, not a small higher depth artifact. */
export function ceilingAt(map: RoomSnapshot, origin: Point, direction: Point, out: Point): Horizontal | null {
  if (direction[1] < .15) return null;
  let best: Horizontal | null = null;
  for (const h of map.horizontal) {
    if (!h.ceiling || h.points.length < 20 || (best && (h.points.length < best.points.length ||
      (h.points.length === best.points.length && h.views <= best.views)))) continue;
    const t = (h.y - origin[1]) / direction[1];
    if (!(t >= .15 && t <= 6) || !near(h, origin[0] + direction[0] * t, origin[2] + direction[2] * t)) continue;
    best = h;
  }
  if (best) ceilingRay(origin, direction, best.y, out);
  return best;
}

function floorAt(map: RoomSnapshot): Height {
  // Wall Lab's gravity-aligned frame is already levelled to local-floor.
  let best: Horizontal | undefined;
  for (const h of map.horizontal) {
    if (!h.ceiling && Math.abs(h.y) < .15 && h.points.length >= 12 && (!best || h.points.length > best.points.length)) best = h;
  }
  return best ? {y: best.y, measured: true} : {y: 0, measured: false};
}

/** User-confirmed endpoints define the wall. No fitted wall, adjacent wall,
 * orthogonality constraint, or estimated boundary may change either point. */
export function wallFromCorners(first: Point, second: Point, floor: Height, eye: Point, id: number, preview = false): Wall | null {
  const dx = second[0] - first[0], dz = second[2] - first[2], len = Math.hypot(dx, dz);
  if (!(len >= .25) || !(first[1] - floor.y > .25)) return null;
  let nx = dz / len, nz = -dx / len;
  const reverse = nx * (eye[0] - first[0]) + nz * (eye[2] - first[2]) < 0;
  if (reverse) { nx = -nx; nz = -nz; }
  const a = reverse ? second : first, b = reverse ? first : second;
  const t = (p: Point) => -nz * p[0] + nx * p[2];
  return {
    id: 'corners:' + id, plane: -id, aliases: [], n: [nx, nz], d: nx * first[0] + nz * first[2],
    a: [a[0], a[2]], b: [b[0], b[2]], bottom: {...floor}, top: {y: first[1], measured: true},
    ends: [{kind: preview && a === second ? 'observed' : 'confirmed', at: t(a)},
      {kind: preview && b === second ? 'observed' : 'confirmed', at: t(b)}],
    views: 0, rms: 0, ready: !preview, scene: false, conflict: false,
  };
}

/** A ghost marker near the aim. Deliberately separate from ceilingRay and
 * confirmation: the suggestion is never used as a measured endpoint. */
export function cornerHint(map: RoomSnapshot, aim: Point, out: Point): boolean {
  let best = .35 ** 2;
  let found = false;
  for (const w of map.walls) {
    if (w.conflict || !w.top.measured || Math.abs(w.top.y - aim[1]) > .12 || w.views < 2) continue;
    for (let i = 0; i < 2; i++) {
      if (w.ends[i].kind !== 'intersection') continue;
      const p = i === 0 ? w.a : w.b;
      const distance = (p[0] - aim[0]) ** 2 + (p[1] - aim[2]) ** 2;
      if (distance >= best) continue;
      best = distance; found = true;
      out[0] = p[0]; out[1] = aim[1]; out[2] = p[1];
    }
  }
  return found;
}

/** The only placement state: no trigger can add a wall until two corners
 * have been deliberately selected. Freeze the measured height at click one. */
export class CornerPlacement {
  first: Point | null = null;
  private floor: Height = {y: 0, measured: false};
  private nextId = 1;

  aim(map: RoomSnapshot, origin: Point, direction: Point, out: Point): number | null {
    const height = this.first?.[1] ?? ceilingAt(map, origin, direction, out)?.y;
    return height === undefined ? null : ceilingRay(origin, direction, height, out);
  }

  confirm(point: Point, map: RoomSnapshot, eye: Point): Wall | null {
    if (!this.first) {
      this.first = [...point];
      this.floor = floorAt(map);
      return null;
    }
    const wall = wallFromCorners(this.first, point, this.floor, eye, this.nextId);
    if (wall) { this.nextId++; this.first = null; }
    return wall;
  }

  preview(point: Point, eye: Point): Wall | null {
    return this.first ? wallFromCorners(this.first, point, this.floor, eye, this.nextId, true) : null;
  }

  cancel(): boolean {
    if (!this.first) return false;
    this.first = null;
    return true;
  }
}
