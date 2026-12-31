import type { P2 } from './line-room.js';

const FACING = Math.cos(17 * Math.PI / 180);

/** Looking and measuring are independent. A corner can settle after the user
 * turns away. Joined corners already have measured support from a locked wall. */
export class EndWatch {
  readonly held: [number, number] = [0, 0];
  private readonly lookedAt: [P2, P2] = [[0, 0], [0, 0]];
  private readonly stableAt: [P2, P2] = [[0, 0], [0, 0]];
  private readonly stable = [0, 0];
  private readonly joined = [false,false];
  private last = -Infinity;

  get both(): boolean {
    return this.held[0] === 1 && this.held[1] === 1 && this.stable[0]! >= 4 && this.stable[1]! >= 4;
  }

  observe(ends: [P2, P2], confirmed: [boolean, boolean], now: number, head: ArrayLike<number>, joined?: [boolean,boolean]): boolean {
    if (now <= this.last) return false;
    let finished = false;
    const fx = -head[8]!, fz = -head[10]!, length = Math.hypot(fx, fz);
    // When a narrow wall fits in the cone, a single look cannot count twice.
    const a = joined?.[0] ? -Infinity : alignment(ends[0],head,fx,fz);
    const b = joined?.[1] ? -Infinity : alignment(ends[1],head,fx,fz);
    const looking = length <= 0.1 || Math.max(a, b) <= FACING * length || a === b ? -1 : a > b ? 0 : 1;
    for (const i of [0, 1] as const) {
      const p = ends[i], seen = this.lookedAt[i], anchor = this.stableAt[i];
      if (now - this.last > 250 || !confirmed[i] || Math.hypot(p[0] - anchor[0], p[1] - anchor[1]) > 0.035) this.stable[i] = 0;
      if (confirmed[i]) {
        if (!this.stable[i]) { anchor[0] = p[0]; anchor[1] = p[1]; }
        this.stable[i]!++;
      }

      if (joined?.[i] && confirmed[i]) {
        finished ||= this.held[i] !== 1;
        this.held[i] = 1;
        this.joined[i] = true;
        continue;
      }
      // A formerly joined end must earn its look if the intersection is lost.
      if (this.joined[i]) { this.held[i] = 0; this.joined[i] = false; }
      if (Math.hypot(p[0] - seen[0], p[1] - seen[1]) > 0.12) this.held[i] = 0;
      if (this.held[i] === 1) continue;
      if (looking !== i || now - this.last > 250) this.held[i] = 0;
      if (looking !== i) continue;
      if (!this.held[i]) { seen[0] = p[0]; seen[1] = p[1]; }
      this.held[i] += 1 / 3;
      if (this.held[i] === 1) finished = true;
    }
    this.last = now;
    return finished;
  }
}

function alignment(p: P2, head: ArrayLike<number>, fx: number, fz: number): number {
  const dx = p[0] - head[12]!, dz = p[1] - head[14]!;
  return (dx * fx + dz * fz) / (Math.hypot(dx, dz) || 1);
}
