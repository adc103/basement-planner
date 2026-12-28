import { WallContact } from '../ui/wall-contact.js';
import { activeTool, Placing, type ActiveTool } from '../app/active-tool.js';
import { createSystem, type Entity, type World } from '@iwsdk/core';
import { AppState, Tool, type ToolId } from '../app-state-component.js';
import { roomState } from '../app/plan-space.js';
import { DimensionHUD } from '../ui/dimension-hud.js';

export type ToolMode = 'inactive'|'workspace-camera'|'workspace-mark'|'hide-area'|'select'|'delete'|'walls'|'doors'|'cutout'|'rooms'|'measure'|'size'|'real-surface';
export interface ToolContext { app: Entity; tool: ActiveTool; mode: ToolMode; dimensionHud: DimensionHUD; contact?: WallContact }
export interface SpatialTool {
  readonly id: string;
  onEnter?(ctx: ToolContext): void;
  onExit?(ctx: ToolContext): void;
  onUpdate(ctx: ToolContext, dt: number): void;
}
export function resolveToolMode(inXR: boolean, ready: boolean, tool: ToolId, marking: boolean, camera: boolean): ToolMode {
  if (!inXR || !ready) return 'inactive';
  if (tool === Tool.Workspace && camera) return 'workspace-camera';
  if (tool === Tool.Workspace && marking) return 'workspace-mark';
  switch (tool) {
    case Tool.Select: case Tool.Workspace: return 'select';
    case Tool.HideArea: return 'hide-area';
    case Tool.Delete: return 'delete';
    case Tool.Walls: return 'walls';
    case Tool.Doors: case Tool.Windows: return 'doors';
    case Tool.Cutout: return 'cutout';
    case Tool.Rooms: return 'rooms';
    case Tool.Measure: return 'measure';
    case Tool.Size: return 'size';
    case Tool.RealWall: case Tool.RealDoor: case Tool.Ceiling: case Tool.Place: return 'real-surface';
    default: return 'inactive';
  }
}

/** Pure lifecycle dispatcher. Keep the old context intact until exit has completed. */
export class ToolLifecycle {
  private active?: SpatialTool;
  private mode: ToolMode = 'inactive';
  private tool: ActiveTool = Tool.None;
  constructor(private readonly ctx: ToolContext) {}
  step(app: Entity, mode: ToolMode, tool: ActiveTool, next: SpatialTool | undefined, dt: number, beforeUpdate?: (ctx: ToolContext) => void): void {
    if (mode !== this.mode || (mode === 'real-surface' && tool !== this.tool) || next !== this.active) {
      this.active?.onExit?.(this.ctx);
      this.ctx.dimensionHud.clearFrom(0);
      this.active = next;
      this.mode = mode;
      this.tool = tool;
      this.ctx.app = app;
      this.ctx.mode = mode;
      this.ctx.tool = tool;
      next?.onEnter?.(this.ctx);
    } else {
      this.ctx.app = app;
      this.ctx.tool = tool;
    }
    beforeUpdate?.(this.ctx);
    this.active?.onUpdate(this.ctx, dt);
  }
  stop(): void {
    this.active?.onExit?.(this.ctx);
    this.active = undefined;
    this.mode = 'inactive';
    this.ctx.dimensionHud.clearFrom(0);
  }
}
type Registry = { tools: Map<string, SpatialTool>; probe?: (ctx: ToolContext) => void };
const registries = new WeakMap<World, Registry>();
function registry(world: World): Registry {
  let r = registries.get(world);
  if (!r) { r = {tools: new Map()}; registries.set(world,r); }
  return r;
}
export function registerSpatialTool(world: World, modes: readonly string[], tool: SpatialTool): () => void {
  const r = registry(world);
  for (const mode of modes) r.tools.set(mode,tool);
  return () => { for (const mode of modes) if (r.tools.get(mode) === tool) r.tools.delete(mode); };
}
export function registerSurfaceProbe(world: World, probe: (ctx: ToolContext) => void): () => void {
  const r = registry(world); r.probe = probe;
  return () => { if (r.probe === probe) r.probe = undefined; };
}

export class ToolHostSystem extends createSystem({ app: { required: [AppState] } }) {
  private hud!: DimensionHUD;
  private contact?: WallContact;
  private lifecycle?: ToolLifecycle;
  private routes!: Registry;
  init(): void {
    this.hud = new DimensionHUD();
    if (new URLSearchParams(location.search).get('wallfx') !== 'off') this.contact = new WallContact(this.world);
    const entity = this.world.createTransformEntity(this.hud.root);
    this.routes = registry(this.world);
    this.lifecycle = new ToolLifecycle({ app: this.queries.app.entities.values().next().value!, tool: Tool.None, mode: 'inactive', dimensionHud: this.hud, contact: this.contact });
    this.cleanupFuncs.push(() => {
      this.lifecycle?.stop();
      // The sprite geometry belongs to Three's shared sprite quad, not to the HUD.
      this.contact?.dispose();
      this.hud.dispose();
      entity.dispose();
    });
  }
  update(dt: number): void {
    const app = this.queries.app.entities.values().next().value;
    if (!app) { this.contact?.hide(); this.lifecycle?.stop(); return; }
    const tool = (app.getValue(AppState, 'tool') ?? Tool.None) as ToolId;
    const session = this.world.renderer.xr.getSession();
    const inXR = session !== null;
    const mode = resolveToolMode(
      inXR, roomState.ready && !app.getValue(AppState, 'settingsOpen'), tool,
      !!app.getValue(AppState, 'workspaceMarking'), !!app.getValue(AppState, 'workspaceCamera'),
    );
    // Wall pictures and boxes are placed by the edit tools; pins and soffits by the surface tools.
    const active = activeTool(tool, app.getValue(AppState, 'objectPreset'));
    const route = mode === 'real-surface' && (active === Placing.box || active === Placing.rect) ? active : mode;
    this.contact?.begin(dt, (session as {frameRate?: number} | null)?.frameRate ?? 90);
    this.lifecycle!.step(app, mode, active, this.routes.tools.get(route), dt, this.routes.probe);
    this.contact?.end();
    this.hud.updateScale(this.player.head, dt);
    app.setValue(AppState,'activeToolMode',mode);
    app.setValue(AppState,'dimensionHudCount',this.hud.visibleCount);
  }
}
