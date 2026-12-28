import type { Vec2 } from './geom2d.js';
import { wallEnds } from './ops.js';
import type { Plan } from './plan.js';

interface Line { id: string; ax: number; ay: number; dx: number; dy: number; len: number; gaps: [number, number][] }

/** Points along a wall that count as seeing it. Just short of the ends, where another wall always meets it. */
const SAMPLES = [.05, .25, .5, .75, .95];
/** What a point sits on does not hide it, nor does a wall you are standing in, inches. */
const NEAR_IN = 9;

/** What the walls hide from where you stand, seen from above. Doorways, openings and windows are clear. */
export class Sight {
  private readonly lines: Line[] = [];

  constructor(plan: Plan) {
    for (const wall of plan.walls) {
      if (wall.demolish) continue;
      let ends;
      try {
        ends = wallEnds(plan, wall);
      } catch {
        continue;
      }
      const dx = ends.b.x - ends.a.x, dy = ends.b.y - ends.a.y, len = Math.hypot(dx, dy);
      if (len < 1) continue;
      this.lines.push({
        id: wall.id, ax: ends.a.x, ay: ends.a.y, dx: dx / len, dy: dy / len, len,
        gaps: plan.openings.filter((o) => o.wallId === wall.id)
          .map((o): [number, number] => [o.offset - o.width / 2, o.offset + o.width / 2]),
      });
    }
  }

  /** No more than `through` walls stand between `from` and the point (plan inches). */
  clear(from: Vec2, x: number, y: number, through = 0): boolean {
    return this.between(from, x, y, '', NEAR_IN, through + 1) <= through;
  }

  /** Walls in the way, counting up to `stop`. `self`: one that never counts; `slack`: how close to the point one may be. */
  private between(from: Vec2, x: number, y: number, self: string, slack: number, stop: number): number {
    let count = 0;
    const rx = x - from.x, ry = y - from.y, reach = Math.hypot(rx, ry);
    for (const w of this.lines) {
      if (w.id === self) continue;
      const cross = rx * w.dy - ry * w.dx;
      if (Math.abs(cross) < 1e-6) continue;
      const ox = w.ax - from.x, oy = w.ay - from.y;
      const t = (ox * w.dy - oy * w.dx) / cross; // along the sight line, 0 to 1
      if (t * reach < NEAR_IN || (1 - t) * reach < slack) continue;
      const u = (ox * ry - oy * rx) / cross; // along the wall, inches
      if (u < 0 || u > w.len || w.gaps.some(([a, b]) => u > a && u < b)) continue;
      if (++count >= stop) break;
    }
    return count;
  }

  /** Whether any part of each wall is in view. */
  walls(from: Vec2, out: Map<string, boolean>): Map<string, boolean> {
    out.clear();
    for (const w of this.lines)
      out.set(w.id, SAMPLES.some((s) => !this.between(from, w.ax + w.dx * w.len * s, w.ay + w.dy * w.len * s, w.id, 1, 1)));
    return out;
  }
}
