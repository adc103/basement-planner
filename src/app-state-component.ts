import { createComponent, Types } from '@iwsdk/core';

export const Tool = {
  None: 'none',
  Walls: 'walls',
  Doors: 'doors',
  Select: 'select',
  Delete: 'delete',
} as const;
export type ToolId = (typeof Tool)[keyof typeof Tool];

export const Display = { Ghost: 'ghost', Solid: 'solid' } as const;

/**
 * App UI state on one entity, so the CLI can read it (`ecs query`) and jump it
 * (`ecs set-component ... tool walls`).
 */
export const AppState = createComponent('AppState', {
  tool: { type: Types.Enum, default: Tool.None, enum: Tool },
  display: { type: Types.Enum, default: Display.Ghost, enum: Display },
  /** Walls in the plan (kept in sync by the plan view). */
  walls: { type: Types.Int32, default: 0 },
  /** Corners placed in the wall chain being drawn (0 = not drawing). */
  chain: { type: Types.Int32, default: 0 },
  /** Length of the wall under the cursor while drawing, inches. */
  liveLengthIn: { type: Types.Float32, default: 0 },
  canUndo: { type: Types.Boolean, default: false },
  canRedo: { type: Types.Boolean, default: false },
  /** Set by the menu's Finish button; the active tool consumes it. */
  finishRequested: { type: Types.Boolean, default: false },
  /** Last hint shown to the user. */
  message: { type: Types.String, default: '' },
});
