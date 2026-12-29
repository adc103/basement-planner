/**
 * Walls put in by hand: each touch or pinch says "a wall is here, facing this way". Touches on the same wall are
 * averaged, walls are squared to the first one when they are nearly square, and walls next to each other in the
 * order they were put in meet at corners. Meters, x and z, y up.
 */

export type HowTaken = 'touch' | 'point' | 'line';
export interface Capture {
  /** A spot on the wall. */
  x: number;
  z: number;
  /** Which way the wall faces, into the room, as measured. */
  nx: number;
  nz: number;
  how: HowTaken;
}
export interface HandWall {
  /** Into the room, after squaring. */
  n: [number, number];
  /** n·p for any spot p on the wall. */
  off: number;
  captures: Capture[];
}
export interface HandSegment {
  wall: number;
  a: [number, number];
  b: [number, number];
  /** Ends that meet the next or previous wall, not guessed from where it was touched. */
  ends: [boolean, boolean];
}

/** Nearer square than this and a wall is made square to the first one. */
export const SQUARE_WITHIN = (7 * Math.PI) / 180;
/** A touch this close to a wall already put in, facing the same way, is another touch on that wall. */
const SAME_FACING = Math.cos((20 * Math.PI) / 180);
const SAME_OFF = 0.25;

export class HandWalls {
  readonly walls: HandWall[] = [];
  /** Every capture in order, so the last one can be taken back. */
  private readonly order: { wall: number; capture: Capture }[] = [];
  square = true;

  /** The facing a capture gets: squared to the first wall's when it is nearly square to it. */
  facing(nx: number, nz: number): [number, number] {
    const l = Math.hypot(nx, nz) || 1;
    nx /= l; nz /= l;
    const first = this.walls[0];
    if (!this.square || !first) return [nx, nz];
    const base = Math.atan2(first.n[1], first.n[0]), a = Math.atan2(nz, nx);
    const k = Math.round((a - base) / (Math.PI / 2)), snapped = base + (k * Math.PI) / 2;
    if (Math.abs(a - snapped) > SQUARE_WITHIN) return [nx, nz];
    return [Math.cos(snapped), Math.sin(snapped)];
  }

  /** Adds a capture; returns which wall it went to. */
  add(c: Capture): number {
    const n = this.facing(c.nx, c.nz);
    let wall = this.walls.findIndex((w) => w.n[0] * n[0] + w.n[1] * n[1] > SAME_FACING && Math.abs(c.x * w.n[0] + c.z * w.n[1] - w.off) < SAME_OFF);
    if (wall < 0) {
      wall = this.walls.length;
      this.walls.push({ n, off: c.x * n[0] + c.z * n[1], captures: [] });
    }
    this.walls[wall]!.captures.push(c);
    this.order.push({ wall, capture: c });
    this.settle(wall);
    return wall;
  }

  /** Takes back the last capture. */
  undo(): void {
    const last = this.order.pop();
    if (!last) return;
    const w = this.walls[last.wall]!;
    w.captures.splice(w.captures.lastIndexOf(last.capture), 1);
    if (w.captures.length) return this.settle(last.wall);
    this.walls.splice(last.wall, 1);
    for (const o of this.order) if (o.wall > last.wall) o.wall--;
  }

  get count(): number {
    return this.order.length;
  }

  /** A wall sits at the average of its touches; touches count more than pinches, which lean on the depth sensor. */
  private settle(i: number): void {
    const w = this.walls[i]!;
    const touched = w.captures.filter((c) => c.how === 'touch'), use = touched.length ? touched : w.captures;
    w.off = use.reduce((s, c) => s + c.x * w.n[0] + c.z * w.n[1], 0) / use.length;
  }

  /** Each wall from corner to corner, walls meeting the one put in before and after them; the last meets the first. */
  segments(): HandSegment[] {
    const ws = this.walls, n = ws.length;
    const meet = (i: number, j: number): [number, number] | null => {
      const p = ws[i]!, q = ws[j]!, det = p.n[0] * q.n[1] - p.n[1] * q.n[0];
      if (i === j || Math.abs(det) < 0.25) return null;
      return [(p.off * q.n[1] - q.off * p.n[1]) / det, (p.n[0] * q.off - q.n[0] * p.off) / det];
    };
    const closed = n >= 3;
    return ws.map((w, i) => {
      const ux = -w.n[1], uz = w.n[0];
      const along = w.captures.map((c) => c.x * ux + c.z * uz);
      const prev = i > 0 ? meet(i - 1, i) : closed ? meet(n - 1, i) : null;
      const next = i < n - 1 ? meet(i, i + 1) : closed ? meet(i, 0) : null;
      const at = (t: number): [number, number] => [w.n[0] * w.off + ux * t, w.n[1] * w.off + uz * t];
      let t0 = Math.min(...along) - 0.3, t1 = Math.max(...along) + 0.3;
      if (prev) t0 = prev[0] * ux + prev[1] * uz;
      if (next) t1 = next[0] * ux + next[1] * uz;
      // Corners given in the other order (going round the other way) still make a wall from one to the other.
      const [lo, hi, e] = t0 <= t1 ? [t0, t1, [!!prev, !!next] as [boolean, boolean]] : [t1, t0, [!!next, !!prev] as [boolean, boolean]];
      return { wall: i, a: at(lo), b: at(hi), ends: e };
    });
  }
}

/**
 * How far a found wall stands from a hand wall facing the same way, in meters; positive when the found wall is out in
 * the room from it. null when none faces the same way nearby.
 */
export function apart(w: HandWall, found: { a: [number, number]; n: [number, number] }[]): number | null {
  let best: number | null = null;
  for (const f of found) {
    if (f.n[0] * w.n[0] + f.n[1] * w.n[1] < 0.95) continue;
    const d = f.a[0] * w.n[0] + f.a[1] * w.n[1] - w.off;
    if (Math.abs(d) < 0.5 && (best === null || Math.abs(d) < Math.abs(best))) best = d;
  }
  return best;
}
