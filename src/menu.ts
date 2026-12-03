import { createSystem, Quaternion, UIKit, UIKitMLAsset, Vector3, VisibilityState, type Entity } from '@iwsdk/core';
import { appContext } from './app/context.js';
import { AppState, Display, Tool, type ToolId } from './app-state-component.js';
import { setPanelActive } from './ui/panel-active.js';
import { MARKER_TYPES } from './core/plan.js';
import { MARKER_INFO } from './core/plan2d.js';

const ABOVE_WRIST_M = 0.14;

const TOOL_BUTTONS: [string, ToolId, string][] = [
  ['tool-walls', Tool.Walls, 'Pinch corners on the floor. Pinch the same spot to finish.'],
  ['tool-doors', Tool.Doors, 'Point at a wall and pinch to add a door.'],
  ['tool-select', Tool.Select, 'Pinch to select. Hold and move to drag a corner, wall or door.'],
  ['tool-delete', Tool.Delete, 'Point at a wall or door and pinch to delete it.'],
  ['tool-align', Tool.Align, 'Pinch the floor in two real corners, far apart.'],
  ['tool-realwall', Tool.RealWall, 'Pinch a real wall near one end, then near the other.'],
  ['tool-realdoor', Tool.RealDoor, 'Pinch the wall just left and just right of a real doorway.'],
  ['tool-measure', Tool.Measure, 'Pinch two points to measure between them.'],
  ['tool-rooms', Tool.Rooms, 'Pinch the floor inside an area closed in by walls to name it.'],
];

/** Door sizes the menu cycles through: width in inches, door or plain opening. */
const DOOR_SIZES: { width: number; door: boolean; label: string }[] = [
  { width: 30, door: true, label: 'Door 30 in' },
  { width: 32, door: true, label: 'Door 32 in' },
  { width: 36, door: true, label: 'Door 36 in' },
  { width: 36, door: false, label: 'Opening 36 in' },
];
const TRACKED_MIN_Y = 0.2;

/**
 * Main menu: floats above the left hand or controller in AR (in front of you
 * when the left input is not tracked) and is hidden on the flat page.
 */
export class MenuSystem extends createSystem({
  app: { required: [AppState] },
}) {
  private panel: Entity | undefined;
  private status: UIKit.Text | null | undefined;
  private displayLabel: UIKit.Text | null | undefined;
  private toolBtns: [ToolId, UIKit.Component | null | undefined][] = [];
  private doorLabel: UIKit.Text | null | undefined;
  private pinLabel: UIKit.Text | null | undefined;
  private shown: boolean | null = null;
  private lastMessage = '';
  private lastTool = '';
  private lastDisplay = '';
  private grip = new Vector3();
  private head = new Vector3();
  private headQuat = new Quaternion();
  private fwd = new Vector3();

  init(): void {
    this.panel = this.world.getSceneEntity('menu');
    const doc = this.world.getSceneObject<UIKitMLAsset>('menu');
    this.status = doc?.getElementById<UIKit.Text>('menu-status');
    this.displayLabel = doc?.getElementById<UIKit.Text>('display-label');
    this.doorLabel = doc?.getElementById<UIKit.Text>('door-size-label');
    this.pinLabel = doc?.getElementById<UIKit.Text>('pin-label');

    const on = (id: string, fn: () => void) => {
      const el = doc?.getElementById(id);
      el?.addEventListener('click', fn);
      this.cleanupFuncs.push(() => el?.removeEventListener('click', fn));
    };
    for (const [id, tool, hint] of TOOL_BUTTONS) {
      this.toolBtns.push([tool, doc?.getElementById(id)]);
      on(id, () => this.withApp((app) => {
        const next = app.getValue(AppState, 'tool') === tool ? Tool.None : tool;
        app.setValue(AppState, 'tool', next);
        app.setValue(AppState, 'message', next === Tool.None ? 'Tool off.' : hint);
      }));
    }
    on('door-size', () => this.withApp((app) => {
      const width = app.getValue(AppState, 'doorWidth');
      const isDoor = app.getValue(AppState, 'doorIsDoor');
      const i = DOOR_SIZES.findIndex((s) => s.width === width && s.door === isDoor);
      const next = DOOR_SIZES[(i + 1) % DOOR_SIZES.length];
      app.setValue(AppState, 'doorWidth', next.width);
      app.setValue(AppState, 'doorIsDoor', next.door);
      this.doorLabel?.setProperties({ text: next.label });
      if (app.getValue(AppState, 'tool') !== Tool.Doors) app.setValue(AppState, 'tool', Tool.Doors);
    }));
    on('tool-pins', () => this.withApp((app) => {
      // First press picks the Pins tool; each press after that moves to the next pin type.
      if (app.getValue(AppState, 'tool') === Tool.Pins) {
        const types = MARKER_TYPES as readonly string[];
        const next = types[(types.indexOf(app.getValue(AppState, 'pinType') ?? 'outlet') + 1) % types.length];
        app.setValue(AppState, 'pinType', next);
      } else {
        app.setValue(AppState, 'tool', Tool.Pins);
      }
      const type = app.getValue(AppState, 'pinType') as keyof typeof MARKER_INFO;
      this.pinLabel?.setProperties({ text: MARKER_INFO[type].name });
      app.setValue(AppState, 'message', `Pins: ${MARKER_INFO[type].name}. Pinch a surface to place it; press Pins again for the next type.`);
    }));
    on('import-room', () => this.withApp((app) => {
      app.setValue(AppState, 'importRequested', true);
      app.setValue(AppState, 'message', 'Importing walls from Space Setup...');
    }));
    on('finish', () => this.withApp((app) => app.setValue(AppState, 'finishRequested', true)));
    on('undo', () => this.withApp((app) => {
      const label = appContext().session.store.undo();
      app.setValue(AppState, 'message', label ? `Undid: ${label}` : 'Nothing to undo.');
    }));
    on('redo', () => this.withApp((app) => {
      const label = appContext().session.store.redo();
      app.setValue(AppState, 'message', label ? `Redid: ${label}` : 'Nothing to redo.');
    }));
    on('display', () => this.withApp((app) => {
      const ghost = app.getValue(AppState, 'display') === Display.Ghost;
      app.setValue(AppState, 'display', ghost ? Display.Solid : Display.Ghost);
    }));
  }

  private withApp(fn: (app: Entity) => void): void {
    const app = this.queries.app.entities.values().next().value;
    if (app) fn(app);
  }

  update(): void {
    const app = this.queries.app.entities.values().next().value;
    if (!app || !this.panel?.object3D) return;
    const inXR = this.world.visibilityState.peek() !== VisibilityState.NonImmersive;
    if (inXR !== this.shown) {
      this.shown = inXR;
      setPanelActive(this.panel, inXR);
    }
    if (!inXR) return;

    this.place(this.panel.object3D);

    const message = app.getValue(AppState, 'message') ?? '';
    if (message !== this.lastMessage) {
      this.lastMessage = message;
      if (message) this.status?.setProperties({ text: message });
    }
    const tool = app.getValue(AppState, 'tool') ?? Tool.None;
    if (tool !== this.lastTool) {
      this.lastTool = tool;
      // Highlight the active tool button.
      for (const [t, btn] of this.toolBtns) btn?.setProperties({ variant: t === tool ? 'primary' : 'secondary' } as never);
    }
    const display = app.getValue(AppState, 'display') ?? Display.Ghost;
    if (display !== this.lastDisplay) {
      this.lastDisplay = display;
      this.displayLabel?.setProperties({ text: display === Display.Ghost ? 'Solid' : 'Ghost' });
    }
  }

  /** Above the left wrist, facing you; in front of you if the left input is lost. */
  private place(obj: { position: Vector3; lookAt: (x: number, y: number, z: number) => void }): void {
    this.player.head.getWorldPosition(this.head);
    this.player.gripSpaces.left.getWorldPosition(this.grip);
    if (this.grip.y > TRACKED_MIN_Y) {
      obj.position.set(this.grip.x, this.grip.y + ABOVE_WRIST_M, this.grip.z);
    } else {
      this.player.head.getWorldQuaternion(this.headQuat);
      this.fwd.set(-0.25, -0.35, -0.6).applyQuaternion(this.headQuat);
      obj.position.copy(this.head).add(this.fwd);
    }
    obj.lookAt(this.head.x, this.head.y, this.head.z);
  }
}
