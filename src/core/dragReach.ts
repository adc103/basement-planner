/**
 * The one mapping from the controller to a held thing while dragging. The
 * held point is where the ray meets the level plane at the handle's height,
 * so pointing further away pushes it further (no walking). Far off, and once
 * the ray tilts level or above, that distance is eased into a limit instead
 * of running away to infinity: one continuous curve, no switch between modes.
 * The thumbstick adds to that distance (push away, pull in), a sideways flick
 * steps a quarter inch, and the point is smoothed a little to take out hand
 * tremor; a fast move catches up at once.
 */

/** Fastest the thumbstick changes reach, meters per second (full deflection). */
export const REACH_SPEED_MPS = 2;
export const REACH_MIN_M = 0.25;
export const REACH_MAX_M = 15;
/** Fine nudge step while holding, inches. */
export const FINE_STEP_IN = 0.25;

/**
 * Distance along the ray to hold at, from where the ray meets the handle's
 * level (`t`, meters; Infinity when it never does): `t` itself up to `soft`,
 * then eased smoothly toward twice `soft` (same slope where they meet).
 */
export function softReach(t: number, soft: number): number {
  if (t <= soft) return t;
  if (!Number.isFinite(t)) return 2 * soft;
  return soft + soft * Math.tanh((t - soft) / soft);
}

/** Where the ray meets the level at height `planeY`: distance along it, or Infinity if it never does (pointing away or level). */
export function planeDistance(originY: number, dirY: number, planeY: number): number {
  if (Math.abs(dirY) < 1e-6) return Infinity;
  const t = (planeY - originY) / dirY;
  return t > 0 ? t : Infinity;
}

/**
 * New reach after a frame of thumbstick (y: -1 full forward = push away).
 * Squared response: a light touch moves a few millimetres a frame, full
 * deflection two meters a second.
 */
export function stickReach(reach: number, stickY: number, dt: number, min = REACH_MIN_M, max = REACH_MAX_M): number {
  const y = Math.abs(stickY) < 0.15 ? 0 : stickY;
  const next = reach - Math.sign(y) * y * y * REACH_SPEED_MPS * dt;
  return Math.min(max, Math.max(min, next));
}

/**
 * Smoothing for the held point: an exponential follow whose time constant
 * shrinks as the move gets faster (a one-euro-like filter), so a still hand
 * is steady and a deliberate swing isn't laggy. Returns the blend factor.
 */
export function smoothFactor(dt: number, speedMps: number): number {
  const tau = 0.08 / (1 + speedMps * 8);
  return 1 - Math.exp(-dt / Math.max(1e-3, tau));
}

/**
 * A press is a click until the held point has moved this far, as an angle
 * seen from the hand. A fixed distance at the held point is far too small
 * across a room (1 in at 4 m is about 0.4 degrees, less than a pinch wobbles).
 */
export const DRAG_START_DEG = 1.5;
const INCH = 0.0254;

/** Movement (inches, at the held point) below which a press held at `reachM` meters is still a click. */
export function dragStartIn(reachM: number): number {
  return Math.max(1, (Math.max(0, reachM) * Math.tan((DRAG_START_DEG * Math.PI) / 180)) / INCH);
}

/**
 * Opening a pinch swings the ray just before the release registers. On a hand
 * release the drag is finished with the ray from this long before the release
 * (never from before the drag began).
 */
export const RELEASE_REWIND_MS = 90;

type Vec3Like = { x: number; y: number; z: number };

/** The last few rays with their times, in a fixed buffer (no allocation per frame). */
export class RayHistory {
  private readonly data: Float64Array;
  private count = 0;
  private head = 0;
  constructor(private readonly capacity = 32) {
    this.data = new Float64Array(capacity * 7);
  }
  clear(): void {
    this.count = 0;
    this.head = 0;
  }
  push(time: number, origin: Vec3Like, dir: Vec3Like): void {
    const i = this.head * 7;
    this.data[i] = time;
    this.data[i + 1] = origin.x;
    this.data[i + 2] = origin.y;
    this.data[i + 3] = origin.z;
    this.data[i + 4] = dir.x;
    this.data[i + 5] = dir.y;
    this.data[i + 6] = dir.z;
    this.head = (this.head + 1) % this.capacity;
    this.count = Math.min(this.count + 1, this.capacity);
  }
  /**
   * The newest ray recorded at or before `time`, written into `out`. False
   * when none is that old (then `out` is left as it was).
   */
  at(time: number, out: { origin: Vec3Like; dir: Vec3Like }): boolean {
    for (let k = 1; k <= this.count; k++) {
      const i = ((this.head - k + this.capacity) % this.capacity) * 7;
      if (this.data[i]! > time) continue;
      out.origin.x = this.data[i + 1]!;
      out.origin.y = this.data[i + 2]!;
      out.origin.z = this.data[i + 3]!;
      out.dir.x = this.data[i + 4]!;
      out.dir.y = this.data[i + 5]!;
      out.dir.z = this.data[i + 6]!;
      return true;
    }
    return false;
  }
}
