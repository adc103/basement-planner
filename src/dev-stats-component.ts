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
  /** Always counting, even with the overlay off: a stalled number means a frozen frame loop. */
  frame: { type: Types.Int32, default: 0 },
  /** Slowest single app-system update since the last reset (CPU ms), and which system. */
  worstSystemMs: { type: Types.Float32, default: 0 },
  worstSystem: { type: Types.String, default: '' },
});
