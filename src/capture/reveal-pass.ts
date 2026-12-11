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

const HIDDEN_BIT=2;
export const HIDDEN_ORDER={mask:-97.9,reset:-97.8,backdrop:-97.7,planes:-97.6,patches:-97.5,splats:-97.4,border:23} as const;
export const writeHiddenStencil={stencilWrite:true,stencilRef:HIDDEN_BIT,stencilWriteMask:HIDDEN_BIT,stencilZPass:ReplaceStencilOp};
export const testHiddenStencil={stencilWrite:true,stencilWriteMask:0,stencilFunc:EqualStencilFunc,stencilFuncMask:HIDDEN_BIT,stencilRef:HIDDEN_BIT};
