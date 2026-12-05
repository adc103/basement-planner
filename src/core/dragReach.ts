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
