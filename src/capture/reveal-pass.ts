// The opening mask records only pixels that pass the normal near-depth test.
// Subsequent passes use reversed depth inside those pixels, so they also need
// the stencil test to tell a visible opening from a closer opaque wall.
import { EqualStencilFunc, ReplaceStencilOp } from '@iwsdk/core';

import { RENDER_ORDER } from '../plan/surface-style.js';
export const REVEAL_ORDER = { walls: RENDER_ORDER.revealWalls, mask: RENDER_ORDER.revealMask, backdrop: RENDER_ORDER.revealBackdrop, splats: RENDER_ORDER.revealSplats, jambs: RENDER_ORDER.revealJambs, plug: RENDER_ORDER.revealPlug } as const;
const OPENING_BIT = 1;

export const writeOpeningStencil = {
  stencilWrite: true,
  stencilRef: OPENING_BIT,
  stencilWriteMask: OPENING_BIT,
  stencilZPass: ReplaceStencilOp,
};

export const testOpeningStencil = {
  stencilWrite: true, // Three enables the stencil test with this property.
  stencilWriteMask: 0,
  stencilFunc: EqualStencilFunc,
  stencilFuncMask: OPENING_BIT,
  stencilRef: OPENING_BIT,
};

/** Pixels of a hidden object. */
const HIDDEN_BIT = 2;
/** Of those, where the scan stands in for it (the rest show the planned finishes). */
const SCAN_BIT = 4;
/** One bit for each tighter mask, so the edge can fade over the rings between them. */
const RING_BITS = [8, 16] as const;
export const HIDDEN_ORDER = {
  mask: -97.9, reset: -97.8, backdrop: -97.7, planes: -97.6, scanReset: -97.58, backing: -97.57, under: -97.55,
  block: -97.53, patches: -97.5, inpaint: -97.49, splats: -97.4, soften: -97.35, border: 23,
} as const;
export const writeHiddenStencil = { stencilWrite: true, stencilRef: HIDDEN_BIT, stencilWriteMask: HIDDEN_BIT, stencilZPass: ReplaceStencilOp };
export const testHiddenStencil = { stencilWrite: true, stencilWriteMask: 0, stencilFunc: EqualStencilFunc, stencilFuncMask: HIDDEN_BIT, stencilRef: HIDDEN_BIT };
/** Mask k of a scan fill, 0 the widest. */
export const writeScanStencil = (k: number) => {
  const bits = k ? RING_BITS[k - 1]! : HIDDEN_BIT | SCAN_BIT;
  return { stencilWrite: true, stencilRef: bits, stencilWriteMask: bits, stencilZPass: ReplaceStencilOp };
};
const test = (mask: number, ref: number) => ({ stencilWrite: true, stencilWriteMask: 0, stencilFunc: EqualStencilFunc, stencilFuncMask: mask, stencilRef: ref });
export const testScanStencil = test(HIDDEN_BIT | SCAN_BIT, HIDDEN_BIT | SCAN_BIT);
/** The ring inside mask k but outside the next. */
export const testRingStencil = (k: number) => {
  const inside = HIDDEN_BIT | SCAN_BIT | (k ? RING_BITS[k - 1]! : 0);
  return test(inside | RING_BITS[k]!, inside);
};
