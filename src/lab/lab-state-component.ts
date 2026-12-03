import { createComponent, Types } from '@iwsdk/core';

export const AnchorStatus = {
  None: 'none',
  Saving: 'saving',
  Saved: 'saved',
  Restoring: 'restoring',
  Restored: 'restored',
  Failed: 'failed',
} as const;

export const InputKind = { None: 'none', Hand: 'hand', Controller: 'controller' } as const;

/**
 * M0 lab state (the `?lab` test page). Kept in ECS so `ecs query` can read the
 * results and `ecs set-component` can prepare a scenario.
 */
export const LabState = createComponent('LabState', {
  /** Lab page on. Starts true with `?lab` in the URL; the CLI can flip it. */
  enabled: { type: Types.Boolean, default: false },
  /** The right ray currently hits a real surface. */
  hitting: { type: Types.Boolean, default: false },
  /** Points dropped this session. */
  points: { type: Types.Int32, default: 0 },
  /** Distance between the last two points, in inches (0 until two exist). */
  distanceIn: { type: Types.Float32, default: 0 },
  lastInput: { type: Types.Enum, default: InputKind.None, enum: InputKind },
  anchorStatus: { type: Types.Enum, default: AnchorStatus.None, enum: AnchorStatus },
  /** Last error message, for the panel and the CLI. */
  message: { type: Types.String, default: '' },
});
