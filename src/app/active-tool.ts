import type { Entity } from '@iwsdk/core';
import { AppState, Tool, type ToolId } from '../app-state-component.js';
import { objectPreset, type ObjectPreset } from '../core/fixtures.js';

/**
 * What the Place tool is putting down, by the chosen object preset's shape.
 * AppState.tool is just 'place'; the tools see one of these as their tool,
 * so pins, wall pictures, boxes and soffits each keep their own pointing.
 */
export const Placing = {
  point: 'place:point',
  rect: 'place:rect',
  box: 'place:box',
  soffit: 'place:soffit',
} as const satisfies Record<ObjectPreset['shape'], string>;
export type PlacingId = (typeof Placing)[keyof typeof Placing];
export type ActiveTool = ToolId | PlacingId;

/** The tool as the tools see it: Place resolved to what it places. */
export function activeTool(tool: string, presetId: string | null | undefined): ActiveTool {
  if (tool !== Tool.Place) return tool as ToolId;
  return Placing[objectPreset(presetId)?.shape ?? 'point'];
}

export function appActiveTool(app: Entity): ActiveTool {
  return activeTool(app.getValue(AppState, 'tool') ?? Tool.None, app.getValue(AppState, 'objectPreset'));
}
