/**
 * Which ends of a wall someone has finished looking at. The headset sees far to the sides, so a corner turns up in its
 * depth long before anyone has turned toward it; an end only counts once they face it and hold it there for a moment.
 */
import type { P2 } from './line-room.js';

/** Facing an end: heads stop short of what the eyes are on, by up to about 15 degrees in recordings. */
const FACING = (17 * Math.PI) / 180;
/** How long an end is held, seconds, and how far it may still move while it is, meters. */
const HOLD = 0.32, STILL = 0.045;
/** An end that later turns out to be further on than this has to be looked at again. */
const MOVED = 0.07;

export class EndWatch {
  /** How far along each end is, 0 to 1. */
  readonly held: [number, number] = [0, 0];
  private readonly from: [P2 | null, P2 | null] = [null, null];

  done(i: 0 | 1): boolean { return this.held[i] >= 1; }
  get both(): boolean { return this.done(0) && this.done(1); }

  /**
   * One frame: where the head is and faces (x and z), the line's ends, and which ends have a corner in view.
   * Returns whether an end was finished just now.
   */
  look(head: P2, forward: P2, ends: [P2, P2], corners: [boolean, boolean], dt: number): boolean {
    let finished = false;
    for (const i of [0, 1] as const) {
      const end = ends[i], from = this.from[i], moved = from ? Math.hypot(end[0] - from[0], end[1] - from[1]) : 0;
      if (this.done(i)) { if (!corners[i] || moved > MOVED) this.reset(i); continue; }
      const x = end[0] - head[0], z = end[1] - head[1], cos = (x * forward[0] + z * forward[1]) / ((Math.hypot(x, z) || 1) * (Math.hypot(...forward) || 1));
      if (dt > 0.3) this.reset(i);
      if (!corners[i] || cos < Math.cos(FACING) || moved > STILL) { this.reset(i); continue; }
      if (!from) this.from[i] = [...end];
      this.held[i] = Math.min(1, this.held[i] + Math.min(dt, 0.11) / HOLD);
      if (this.done(i)) finished = true;
    }
    return finished;
  }

  private reset(i: 0 | 1): void { this.held[i] = 0; this.from[i] = null; }
}
