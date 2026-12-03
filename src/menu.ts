import { createSystem, Quaternion, UIKit, UIKitMLAsset, Vector3, VisibilityState, type Entity } from '@iwsdk/core';
import { appContext } from './app/context.js';
import { AppState, Display, Tool } from './app-state-component.js';
import { setPanelActive } from './ui/panel-active.js';

const ABOVE_WRIST_M = 0.14;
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
  private wallsBtn: UIKit.Component | null | undefined;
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
    this.wallsBtn = doc?.getElementById('tool-walls');

    const on = (id: string, fn: () => void) => {
      const el = doc?.getElementById(id);
      el?.addEventListener('click', fn);
      this.cleanupFuncs.push(() => el?.removeEventListener('click', fn));
    };
    on('tool-walls', () => this.withApp((app) => {
      const next = app.getValue(AppState, 'tool') === Tool.Walls ? Tool.None : Tool.Walls;
      app.setValue(AppState, 'tool', next);
      app.setValue(AppState, 'message', next === Tool.Walls ? 'Pinch corners on the floor.' : 'Walls tool off.');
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
      this.wallsBtn?.setProperties({ variant: tool === Tool.Walls ? 'primary' : 'secondary' } as never);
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
