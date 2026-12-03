import { createComponent, Types } from '@iwsdk/core';

/**
 * Performance readout for development. Lives on one app entity so the CLI can
 * read it (`ecs query`) or switch it on (`ecs set-component ... enabled true`).
 */
export const DevStats = createComponent('DevStats', {
  enabled: { type: Types.Boolean, default: false },
  fps: { type: Types.Float32, default: 0 },
  frameMs: { type: Types.Float32, default: 0 },
  worstFrameMs: { type: Types.Float32, default: 0 },
  drawCalls: { type: Types.Int32, default: 0 },
  triangles: { type: Types.Int32, default: 0 },
});
