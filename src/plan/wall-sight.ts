import type { BufferAttribute, BufferGeometry, LineSegments } from '@iwsdk/core';
import type { Vec2 } from '../core/geom2d.js';
import type { Plan } from '../core/plan.js';
import { Sight } from '../core/sight.js';

/** How strongly an outline shows when another wall stands in front of it. */
const BEHIND = .1;
/** Look again after moving this far, inches. */
const STEP_IN = 6;
const FADE_S = .22;

/** Shared with the labels: the walls and your place in the plan, or null when nothing hides anything. */
export const roomSight: { sight: Sight | null; head: Vec2 } = { sight: null, head: { x: 0, y: 0 } };

/**
 * See-through walls showed every outline through every other one. This keeps the walls you could see from
 * where you stand crisp and draws the ones behind them faintly.
 */
export class WallSight {
  private nodes?: Plan['nodes'];
  private walls?: Plan['walls'];
  private openings?: Plan['openings'];
  private readonly from: Vec2 = { x: Infinity, y: 0 };
  private readonly seen = new Map<string, boolean>();
  private readonly shown = new Map<string, number>();
  private readonly drawn = new WeakMap<BufferGeometry, number>();
  private version = 0;

  /** on: see-through walls, in the headset. Else everything is at full strength. */
  update(on: boolean, plan: Plan, head: Vec2, dt: number, outlines: readonly LineSegments[]): void {
    let changed = false;
    if (on) {
      if (this.nodes !== plan.nodes || this.walls !== plan.walls || this.openings !== plan.openings || !roomSight.sight) {
        this.nodes = plan.nodes;
        this.walls = plan.walls;
        this.openings = plan.openings;
        roomSight.sight = new Sight(plan);
        this.from.x = Infinity;
      }
      roomSight.head.x = head.x;
      roomSight.head.y = head.y;
      if (!(Math.hypot(head.x - this.from.x, head.y - this.from.y) < STEP_IN)) {
        this.from.x = head.x;
        this.from.y = head.y;
        roomSight.sight.walls(this.from, this.seen);
      }
    } else roomSight.sight = null;
    for (const wall of plan.walls) {
      const goal = !on || this.seen.get(wall.id) !== false ? 1 : BEHIND;
      const now = this.shown.get(wall.id) ?? goal;
      const next = now < goal ? Math.min(goal, now + dt / FADE_S) : Math.max(goal, now - dt / FADE_S);
      if (next === now && this.shown.has(wall.id)) continue;
      this.shown.set(wall.id, next);
      changed = true;
    }
    if (changed) this.version++;
    for (const { geometry } of outlines) this.paint(geometry);
  }

  private paint(geometry: BufferGeometry): void {
    if (this.drawn.get(geometry) === this.version) return;
    this.drawn.set(geometry, this.version);
    const color = geometry.getAttribute('color') as BufferAttribute | undefined;
    const ranges = geometry.userData.wallRanges as Map<string, [number, number]> | undefined;
    if (!color || color.itemSize !== 4 || !ranges) return;
    // Ranges count position numbers (three a vertex).
    for (const [id, [start, end]] of ranges) {
      const alpha = this.shown.get(id) ?? 1;
      for (let i = start / 3; i < end / 3; i++) color.array[i * 4 + 3] = alpha;
    }
    color.needsUpdate = true;
  }
}
