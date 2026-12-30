import type { P2 } from './line-room.js';

/** Four independent depth updates within 35 mm. A held head pose alone
 * cannot finish a wall. Both ends can settle during the same updates. */
export class EndWatch {
  readonly held: [number, number] = [0, 0];
  private readonly from: [P2, P2] = [[0, 0], [0, 0]];
  private last = -Infinity;

  done(i: 0 | 1): boolean { return this.held[i] === 1; }
  get both(): boolean { return this.done(0) && this.done(1); }

  observe(ends: [P2, P2], confirmed: [boolean, boolean], now: number): boolean {
    if (now <= this.last) return false;
    let finished = false;
    for (const i of [0, 1] as const) {
      const p = ends[i], q = this.from[i];
      if (!confirmed[i] || Math.hypot(p[0] - q[0], p[1] - q[1]) > 0.035 ||
          (!this.done(i) && now - this.last > 250)) this.held[i] = 0;
      if (!confirmed[i] || this.done(i)) continue;
      if (!this.held[i]) { q[0] = p[0]; q[1] = p[1]; }
      this.held[i] += 0.25;
      if (this.done(i)) finished = true;
    }
    this.last = now;
    return finished;
  }
}
