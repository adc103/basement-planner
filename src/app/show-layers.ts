import { appActiveTool, Placing, type ActiveTool } from './active-tool.js';
import type { Entity } from '@iwsdk/core';
import { AppState, Selection, Tool, tourView, type ToolId } from '../app-state-component.js';

/**
 * View > Show: layers you can hide (and the scan). A hidden layer still
 * shows while a tool that edits it is on, and the one item you have
 * selected stays drawn, so you can always see what you are working on.
 * The choice is remembered on this device.
 */
export const LAYERS = {
  pictures: { field: 'showPictures', button: 'show-pictures', label: 'Pictures', tools: [] as ActiveTool[] },
  fixtures: { field: 'showFixtures', button: 'show-fixtures', label: 'Objects', tools: [Placing.box] as ActiveTool[] },
  realWalls: { field: 'showRealWalls', button: 'show-realwalls', label: 'Real walls', tools: [Tool.RealWall, Tool.RealDoor, Tool.Cutout, Tool.Delete, Tool.Align] as ActiveTool[] },
  planWalls: { field: 'showPlanWalls', button: 'show-planwalls', label: 'Planned walls', tools: [Tool.Walls, Tool.Doors, Tool.Windows, Tool.Delete] as ActiveTool[] },
  hiddenRegions:{field:'showHiddenRegions',button:'show-hidden-regions',label:'Hidden objects',tools:[] as ActiveTool[]},
  floors: { field: 'showFloorFinishes', button: 'show-floor-finishes', label: 'Floor finishes', tools: [Tool.Rooms] as ActiveTool[] },
  ceilings: { field: 'showCeilings', button: 'show-ceilings', label: 'Ceilings', tools: [Tool.Ceiling, Placing.soffit, Tool.Delete] as ActiveTool[] },
  measures: { field: 'showMeasures', button: 'show-measures', label: 'Measurements', tools: [Tool.Measure, Tool.Delete] as ActiveTool[] },
  roomNames: { field: 'showRoomNames', button: 'show-roomnames', label: 'Room names', tools: [Tool.Rooms] as ActiveTool[] },
} as const;
export type LayerId = keyof typeof LAYERS;
type ShowField = (typeof LAYERS)[LayerId]['field'] | 'alignmentOverlay';

const KEY = 'bp:show';

/** Saved choices, applied to AppState once at start. */
export function loadShowPrefs(app: Entity): void {
  let saved: Record<string, boolean> = {};
  try {
    saved = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<string, boolean>;
  } catch {
    saved = {};
  }
  for (const l of Object.values(LAYERS)) if (typeof saved[l.field] === 'boolean') app.setValue(AppState, l.field, saved[l.field]);
  if (typeof saved.alignmentOverlay === 'boolean') app.setValue(AppState, 'scanShown', saved.alignmentOverlay);
}

export function saveShowPrefs(app: Entity): void {
  const out: Partial<Record<ShowField, boolean>> = {};
  for (const l of Object.values(LAYERS)) out[l.field] = !!app.getValue(AppState, l.field);
  out.alignmentOverlay = !!app.getValue(AppState, 'scanShown');
  try {
    localStorage.setItem(KEY, JSON.stringify(out));
  } catch {
    // Private mode or full storage: the choice lasts this session only.
  }
}

/** The layer is on, or a tool that edits it is. */
export function layerShown(app: Entity, layer: LayerId): boolean {
  if ((layer === 'roomNames' || layer === 'measures') && app.getValue(AppState, 'tool') === Tool.Walkthrough) return false;
  // Keep the design ready under the hidden parent for instant room comparisons.
  if (tourView(app)) {
    if (layer === 'realWalls') return false;
    if (layer === 'planWalls' || layer === 'fixtures' || layer === 'floors' || layer === 'ceilings') return true;
  }
  const l = LAYERS[layer];
  if (app.getValue(AppState, l.field) ?? true) return true;
  return (l.tools as readonly ActiveTool[]).includes(appActiveTool(app));
}

/** Id of the selected item of this kind, or '' (drawn even when its layer is hidden). */
export function selectedOf(app: Entity, kind: (typeof Selection)[keyof typeof Selection]): string {
  if (app.getValue(AppState, 'tool') === Tool.Walkthrough) return '';
  return app.getValue(AppState, 'selectedKind') === kind ? (app.getValue(AppState, 'selectedId') ?? '') : '';
}

/** One string that changes whenever what the layers show could change. */

/**
 * What each layer actually draws (walls drawn, or 1/0), reported by the
 * systems that own them and copied to AppState.layersDrawn for tests.
 */
const drawn: Record<string, number> = {};
let drawnVersion = 0;
export function reportDrawn(layer: LayerId, n: number): void {
  if (drawn[layer] === n) return;
  drawn[layer] = n;
  drawnVersion++;
}
export function drawnSummary(): { version: number; text: string } {
  return { version: drawnVersion, text: Object.keys(LAYERS).map((k) => `${k}:${drawn[k] ?? 0}`).join(' ') };
}


/** A review affects the wall kinds present before or after an edit. No arrays
 * or objects are allocated when this is queried from the render loop. */
export function changedWallLayerMask(plan:import('../core/plan.js').Plan, ids:ReadonlySet<string>):number{
  let mask=0;
  for(const wall of plan.walls)if(ids.has(wall.id)){
    mask|=wall.kind==='existing'?1:2;
    if(mask===3)break;
  }
  return mask;
}
