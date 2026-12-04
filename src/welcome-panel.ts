import { createSystem, Quaternion, UIKit, UIKitMLAsset, Vector3, VisibilityState, type Entity } from '@iwsdk/core';
import { appContext } from './app/context.js';
import { AppState, Tool } from './app-state-component.js';
import { setPanelActive } from './ui/panel-active.js';

/** How far in front of you the start card opens, and how far below eye level, metres. */
const CARD_AHEAD_M = 1.2;
const CARD_BELOW_M = 0.12;
/** About 60 cm wide at that distance: easy to read, not a wall. */
const CARD_SCALE = 0.15;
const FLAT_BODY = 'Lay out new walls, doors and rooms in your real basement. Run Space Setup on the headset first and the app finds your walls.';

/**
 * The welcome panel. On the flat page: the Enter AR button. In AR it becomes
 * a start card in front of you: where the menu is, and Import room when
 * Space Setup knows the room and the plan has no real walls yet. It goes away
 * on Got it, on Import room, or once you pick a tool, and comes back on the
 * next AR session only while the plan is still empty.
 */
export class WelcomePanelSystem extends createSystem({
  app: { required: [AppState] },
}) {
  private entity: Entity | undefined;
  private heading: UIKit.Text | null | undefined;
  private body: UIKit.Text | null | undefined;
  private room: UIKit.Component | null | undefined;
  private importBtn: UIKit.Component | null | undefined;
  private okBtn: UIKit.Component | null | undefined;
  private xrButton: UIKit.Component | null | undefined;
  private exitButton: UIKit.Component | null | undefined;
  /** In AR: the card is up. */
  private cardUp = false;
  /** Frames since entering AR (the head pose settles over the first few). */
  private arFrames = -1;
  private placed = false;
  private showImport: boolean | null = null;
  private head = new Vector3();
  private quat = new Quaternion();
  private fwd = new Vector3();

  init(): void {
    const panel = this.world.getSceneObject<UIKitMLAsset>('welcome-panel');
    this.entity = this.world.getSceneEntity('welcome-panel');
    this.xrButton = panel?.getElementById('xr-button');
    this.exitButton = panel?.getElementById('exit-button');
    this.heading = panel?.getElementById<UIKit.Text>('welcome-heading');
    this.body = panel?.getElementById<UIKit.Text>('welcome-body');
    this.room = panel?.getElementById('welcome-room');
    this.importBtn = panel?.getElementById('start-import');
    this.okBtn = panel?.getElementById('start-ok');
    for (const [el, id] of [[this.importBtn, 'start-import'], [this.okBtn, 'start-ok']] as const) if (el) el.name = id;
    if (this.xrButton == null || this.exitButton == null) return;
    if (!this.world.xrEnabled) {
      this.xrButton.setProperties({ display: 'none' });
      this.exitButton.setProperties({ display: 'none' });
      return;
    }
    const launchXR = () => this.world.launchXR();
    const onImport = () =>
      this.withApp((app) => {
        app.setValue(AppState, 'importRequested', true);
        app.setValue(AppState, 'message', 'Importing walls from Space Setup...');
        this.hideCard();
      });
    const onOk = () => this.withApp((app) => {
      app.setValue(AppState, 'message', 'Raise your left wrist for the menu.');
      this.hideCard();
    });
    this.xrButton.addEventListener('click', launchXR);
    this.importBtn?.addEventListener('click', onImport);
    this.okBtn?.addEventListener('click', onOk);
    this.cleanupFuncs.push(
      () => this.xrButton?.removeEventListener('click', launchXR),
      () => this.importBtn?.removeEventListener('click', onImport),
      () => this.okBtn?.removeEventListener('click', onOk),
      this.world.visibilityState.subscribe((state) => {
        const is2D = state === VisibilityState.NonImmersive;
        if (is2D) this.flatPage();
        else if (this.arFrames < 0) this.startCard();
      }),
    );
  }

  private withApp(fn: (app: Entity) => void): void {
    const app = this.queries.app.entities.values().next().value;
    if (app) fn(app);
  }

  private flatPage(): void {
    this.arFrames = -1;
    this.cardUp = false;
    this.heading?.setProperties({ text: 'Plan walls in your real room' });
    this.body?.setProperties({ text: FLAT_BODY });
    for (const el of [this.room, this.importBtn, this.okBtn, this.exitButton]) el?.setProperties({ display: 'none' });
    this.xrButton?.setProperties({ display: 'flex' });
    this.showImport = null;
    if (this.entity) {
      // Back where the scene puts it for the flat page.
      this.entity.object3D?.position.set(0, 1.85, -2.2);
      this.entity.object3D?.rotation.set((-6 * Math.PI) / 180, 0, 0);
      this.entity.object3D?.scale.setScalar(0.27);
      setPanelActive(this.entity, true);
    }
  }

  private startCard(): void {
    this.arFrames = 0;
    this.placed = false;
    const plan = appContext().session.store.plan;
    // Only while you are starting out: an empty plan.
    const empty = plan.walls.length === 0 && plan.rooms.length === 0;
    this.cardUp = empty;
    this.xrButton?.setProperties({ display: 'none' });
    this.exitButton?.setProperties({ display: 'none' });
    if (!this.entity) return;
    setPanelActive(this.entity, false);
    if (!empty) return;
    this.heading?.setProperties({ text: 'Your menu is on your left wrist' });
    this.body?.setProperties({ text: 'Raise your left wrist to open it. Point with your right hand and pinch to press.' });
    this.okBtn?.setProperties({ display: 'flex' });
  }

  private hideCard(): void {
    this.cardUp = false;
    if (this.entity) setPanelActive(this.entity, false);
  }

  update(): void {
    if (this.arFrames < 0 || !this.cardUp) return;
    const app = this.queries.app.entities.values().next().value;
    if (!app || !this.entity?.object3D) return;
    this.arFrames++;
    // Picking any tool means you found the menu: the card has done its job.
    if ((app.getValue(AppState, 'tool') ?? Tool.None) !== Tool.None) return this.hideCard();
    const plan = appContext().session.store.plan;
    const hasReal = plan.walls.some((w) => w.kind === 'existing');
    const offer = (app.getValue(AppState, 'spaceSetupWalls') ?? 0) > 0 && !hasReal;
    if (offer !== this.showImport) {
      this.showImport = offer;
      this.room?.setProperties({ display: offer ? 'flex' : 'none' });
      this.importBtn?.setProperties({ display: offer ? 'flex' : 'none' });
    }
    if (hasReal || plan.walls.length) return this.hideCard();
    // Place it once the head pose has settled: in front, a little low, facing you, then it stays put.
    if (!this.placed && this.arFrames > 10) {
      this.placed = true;
      this.player.head.getWorldPosition(this.head);
      this.player.head.getWorldQuaternion(this.quat);
      this.fwd.set(0, 0, -1).applyQuaternion(this.quat);
      this.fwd.y = 0;
      if (this.fwd.lengthSq() < 1e-6) this.fwd.set(0, 0, -1);
      this.fwd.normalize();
      const o = this.entity.object3D;
      o.position.set(this.head.x + this.fwd.x * CARD_AHEAD_M, this.head.y - CARD_BELOW_M, this.head.z + this.fwd.z * CARD_AHEAD_M);
      o.lookAt(this.head.x, this.head.y - CARD_BELOW_M, this.head.z);
      o.scale.setScalar(CARD_SCALE);
      setPanelActive(this.entity, true);
    }
  }
}
