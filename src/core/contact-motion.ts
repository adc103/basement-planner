import type { WallPick } from './pick.js';
import type { Plan } from './plan.js';
import { insideOutline } from './wallFace.js';

export const CONTACT_COUNT = 81;
const pitch = 2.25; // inches on the wall, independent of ray distance

/** A few late frames retire the decoration. A stable interval is required
 * before it can come back, even if the tool or wall changes. */
export class MotionBudget {
  private debt = 0;
  private pause = 0;
  step(dt: number, hz: number): boolean {
    const frame = 1 / (hz >= 60 && hz <= 144 ? hz : 90);
    if (dt > frame * 1.4) this.debt += 1;
    else if (dt > frame * 1.12) this.debt += 0.25;
    else this.debt = Math.max(0, this.debt - 0.12);
    if (this.debt >= 3) {
      this.pause = 2;
      this.debt = 0;
    }
    this.pause = Math.max(0, this.pause - Math.min(dt, frame));
    return this.pause === 0;
  }
}

/** A single expanding crest settles into a stationary pool of dots.
 * Positions stay on the wall grid even when the pointer crosses a cell. */
export class ContactMotion {
  readonly dots = new Float32Array(CONTACT_COUNT * 3);
  count = 0;
  private point = { u: 0, v: 0 };
  private age = 0;
  private plan?: Plan;
  private wall = '';
  private u = 0;
  private v = 0;

  reset(): void {
    this.plan = undefined;
    this.count = 0;
    this.age = 0;
  }

  update(plan: Plan, hit: WallPick, dt: number): boolean {
    if (this.wall !== hit.wall.id || !this.plan) this.age = 0;
    if (this.age >= 0.28 && this.plan === plan && Math.abs(this.u - hit.along) < 0.12 &&
        Math.abs(this.v - hit.height) < 0.12) return false;
    this.plan = plan;
    this.wall = hit.wall.id;
    this.u = hit.along;
    this.v = hit.height;
    this.age += Math.min(0.033, dt);
    this.count = 0;
    const front = this.age / 0.28 * 5.7;
    const cx = Math.round(this.u / pitch), cy = Math.round(this.v / pitch);
    for (let j = -4; j <= 4; j++) {
      const v = (cy + j) * pitch;
      if (v < 0.15 || v > hit.wall.height - 0.15) continue;
      for (let i = -4; i <= 4; i++) {
        const u = (cx + i) * pitch;
        if (u < 0.15 || u > hit.length - 0.15) continue;
        const dx = (u - this.u) / pitch, dy = (v - this.v) / pitch;
        const r2 = dx * dx + dy * dy;
        if (r2 >= 19) continue;
        const behind = front - Math.sqrt(r2);
        if (behind <= 0) continue;
        const crest = Math.max(0, 1 - Math.abs(behind - 0.6) * 1.4);
        const radius = (0.096 + 0.05 * crest) * (1 - r2 / 19) * Math.min(1, behind * 2);
        if (radius < 0.022 || !this.solid(plan, u, v)) continue;
        const k = this.count++ * 3;
        this.dots[k] = u;
        this.dots[k+1] = v;
        this.dots[k+2] = radius;
      }
    }
    return true;
  }

  private solid(plan: Plan, u: number, v: number): boolean {
    for (let i = 0; i < plan.openings.length; i++) {
      const o = plan.openings[i];
      if (o.wallId === this.wall && Math.abs(u - o.offset) <= o.width / 2 + 0.15 &&
          v >= o.sill - 0.15 && v <= o.sill + o.height + 0.15) return false;
    }
    this.point.u = u;
    this.point.v = v;
    for (let i = 0; i < plan.cutouts.length; i++) {
      const c = plan.cutouts[i];
      if (c.wallId === this.wall && insideOutline(this.point, c.points)) return false;
    }
    return true;
  }
}
