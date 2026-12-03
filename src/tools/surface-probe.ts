import { Vector3 } from '@iwsdk/core';

/**
 * Where the right-hand ray meets the real room this frame (hit-test), shared
 * so other systems can read it without a second hit-test source. Written by
 * the real tools system while a tool that needs it is active.
 */
export const surfaceProbe = {
  hit: false,
  p: new Vector3(),
  /** Surface normal (+Y of the hit pose). */
  n: new Vector3(),
};
