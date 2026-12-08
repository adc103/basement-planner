// The opening mask records only pixels that pass the normal near-depth test.
// Subsequent passes use reversed depth inside those pixels, so they also need
// the stencil test to tell a visible opening from a closer opaque wall.
import { EqualStencilFunc, ReplaceStencilOp } from '@iwsdk/core';

export const REVEAL_ORDER = { walls: -101, mask: -100, backdrop: -99.5, splats: -99, jambs: -98.5, plug: -98 } as const;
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
