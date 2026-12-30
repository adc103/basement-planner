/**
 * What is drawn of a wall's line, kept apart from what is measured. Depth pictures arrive a few times a second and each
 * moves the measured line a little; the drawn one glides there, so nothing on the wall jumps. Where the hand points on
 * it is worked out from the drawn line every frame, so it never waits for a picture. Meters, x and z.
 */
import type { P2 } from './line-room.js';

export interface Seen { a: P2; b: P2; n: P2 }

/** How much of the way to go this frame: the same speed at any frame rate. */
export const ease = (dt: number, rate: number): number => 1 - Math.exp(-Math.max(0, dt) * rate);

export class GlideLine {
  a: P2 = [0, 0];
  b: P2 = [0, 0];
  n: P2 = [0, 1];
  private to: Seen | null = null;

  get shown(): boolean { return this.to !== null; }

  /** The newest measurement. On another wall it goes straight there and says so. */
  aim(s: Seen): boolean {
    const fresh = !this.to || !this.sameWall(s);
    this.to = { a: [...s.a], b: [...s.b], n: [...s.n] };
    if (fresh) this.jump();
    return fresh;
  }

  /** Starts as a single spot and opens out to the measured ends. */
  openFrom(p: P2, s: Seen): void {
    this.to = { a: [...s.a], b: [...s.b], n: [...s.n] };
    this.a = [...p]; this.b = [...p]; this.n = [...s.n];
  }

  jump(): void {
    if (!this.to) return;
    this.a = [...this.to.a]; this.b = [...this.to.b]; this.n = [...this.to.n];
  }

  clear(): void { this.to = null; }

  step(dt: number, rate = 14): void {
    if (!this.to) return;
    const k = ease(dt, rate);
    for (const i of [0, 1] as const) {
      this.a[i] += (this.to.a[i] - this.a[i]) * k;
      this.b[i] += (this.to.b[i] - this.b[i]) * k;
      this.n[i] += (this.to.n[i] - this.n[i]) * k;
    }
    const l = Math.hypot(this.n[0], this.n[1]) || 1;
    this.n[0] /= l; this.n[1] /= l;
  }

  get length(): number { return Math.hypot(this.b[0] - this.a[0], this.b[1] - this.a[1]); }

  /** Where a ray meets the wall: how far along the ray, and how far past the nearer end (0 or less: on the line). */
  hit(o: ArrayLike<number>, d: ArrayLike<number>): { t: number; past: number } | null {
    if (!this.to) return null;
    const into = d[0]! * this.n[0] + d[2]! * this.n[1];
    if (into > -0.05) return null;
    const mx = (this.a[0] + this.b[0]) / 2, mz = (this.a[1] + this.b[1]) / 2;
    const t = ((mx - o[0]!) * this.n[0] + (mz - o[2]!) * this.n[1]) / into;
    if (!(t > 0.05 && t < 9)) return null;
    const x = o[0]! + d[0]! * t - mx, z = o[2]! + d[2]! * t - mz;
    return { t, past: Math.abs(x * -this.n[1] + z * this.n[0]) - this.length / 2 };
  }

  private sameWall(s: Seen): boolean {
    const mx = (s.a[0] + s.b[0]) / 2 - this.a[0], mz = (s.a[1] + s.b[1]) / 2 - this.a[1];
    return s.n[0] * this.n[0] + s.n[1] * this.n[1] > 0.96 && Math.abs(mx * this.n[0] + mz * this.n[1]) < 0.2;
  }
}
