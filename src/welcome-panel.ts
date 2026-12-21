import { setupCard } from './core/setup-card.js';
import { roomState } from './app/plan-space.js';
import { say } from './app/say.js';
import { feedback } from './input/feedback.js';
import { createSystem, Quaternion, UIKit, UIKitMLAsset, Vector3, VisibilityState, type Entity } from '@iwsdk/core';
import { appContext } from './app/context.js';
import { AppState, Tool } from './app-state-component.js';
import { setPanelActive } from './ui/panel-active.js';

/** How far in front of you the start card opens, and how far below eye level, metres. */
const CARD_AHEAD_M = 1.2;
const CARD_BELOW_M = 0.12;
/** About 60 cm wide at that distance: easy to read, not a wall. */
const CARD_SCALE = 0.15;
const FLAT_BODY =
  'Use a room saved on your Quest or draw your own walls.';

/**
 * The welcome panel. On the flat page: the Enter AR button. In AR, while the
 * plan has no real walls, it becomes the start card, following the Space
 * Setup flow (SpaceSetupSystem): looking for the room Quest saved, then Import
 * Space Setup (its walls drawn in the room meanwhile) or, with no room saved,
 * Scan room (Quest's own room scan) or the way there in Settings. It goes
 * away on Import Space Setup, Not now, or once you pick a tool.
 */
export class WelcomePanelSystem extends createSystem({
  app: { required: [AppState] },
}) {
  private entity: Entity | undefined;
  private heading: UIKit.Text | null | undefined;
  private body: UIKit.Text | null | undefined;
  private cornersBtn: UIKit.Component | null | undefined;
  private room: UIKit.Text | null | undefined;
  private importBtn: UIKit.Component | null | undefined;
  private drawBtn: UIKit.Component | null | undefined;
  private scanBtn: UIKit.Component | null | undefined;
  private alignBtn: UIKit.Component | null | undefined;
  private okLabel: UIKit.Text | null | undefined;
  /** Last start-card state drawn ("found:4 walls" ...). */
  private drawn = '';
  private okBtn: UIKit.Component | null | undefined;
  private xrButton: UIKit.Component | null | undefined;
  private exitButton: UIKit.Component | null | undefined;
  /** In AR: the card is up. */
  private cardUp = false;
  /** Frames since entering AR (the head pose settles over the first few). */
  private arFrames = -1;
  private placed = false;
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
    this.room = panel?.getElementById<UIKit.Text>('welcome-room');
    this.cornersBtn = panel?.getElementById('start-corners');
    if (this.cornersBtn) this.cornersBtn.name = 'start-corners';
    const onCorners = () => this.withApp(app => {
      if (this.lockCard && app.getValue(AppState, 'roomLock') === 'lost' && appContext().session.store.plan.reference)
        app.setValue(AppState, 'cornerAlignRequested', true);
    });
    this.cornersBtn?.addEventListener('click', onCorners);
    this.cleanupFuncs.push(() => this.cornersBtn?.removeEventListener('click', onCorners));
    this.importBtn = panel?.getElementById('start-import');
    this.okBtn = panel?.getElementById('start-ok');
    this.drawBtn = panel?.getElementById('start-draw');
    this.scanBtn = panel?.getElementById('start-scan');
    this.alignBtn = panel?.getElementById('start-align');
    if (this.alignBtn) this.alignBtn.name = 'start-align';
    // Align fits the plan to Space Setup, and asks for two corners if that cannot settle it.
    const onAlign = () => this.withApp(app => {
      if (this.lockCard && app.getValue(AppState, 'roomLock') === 'lost') app.setValue(AppState, 'realignRequested', true);
    });
    this.alignBtn?.addEventListener('click', onAlign);
    this.cleanupFuncs.push(() => this.alignBtn?.removeEventListener('click', onAlign));
    this.okLabel = panel?.getElementById<UIKit.Text>('start-ok-label');
    for (const [el, id] of [
      [this.importBtn, 'start-import'],
      [this.okBtn, 'start-ok'],
      [this.scanBtn, 'start-scan'],
      [this.drawBtn, 'start-draw'],
    ] as const)
      if (el) el.name = id;
    if (this.xrButton == null || this.exitButton == null) return;
    if (!this.world.xrEnabled) {
      this.xrButton.setProperties({ display: 'none' });
      this.exitButton.setProperties({ display: 'none' });
      return;
    }
    const launchXR = () => {
      feedback.unlock();
      return this.world.launchXR();
    };
    const onImport = () =>
      this.withApp((app) => {
        if (!this.cardUp || this.lockCard || !roomState.ready || app.getValue(AppState, 'roomSetup') !== 'found') return;
        app.setValue(AppState, 'roomSetup', 'importing');
        app.setValue(AppState, 'importRequested', true);
        say(app, 'Importing walls from Space Setup...');
      });
    const onOk = () =>
      this.withApp((app) => {
        say(app, 'Raise your left wrist for the menu.');
        app.setValue(AppState, 'roomSetup', 'done');
        this.hideCard();
      });
    const onDraw = () => this.withApp((app) => {
      if (!roomState.ready || !this.cardUp || this.lockCard || app.getValue(AppState, 'tool') !== Tool.None) return;
      app.setValue(AppState, 'roomSetup', 'done');
      app.setValue(AppState, 'tool', Tool.Walls);
      this.hideCard();
    });
    this.drawBtn?.addEventListener('click', onDraw);
    this.cleanupFuncs.push(() => this.drawBtn?.removeEventListener('click', onDraw));
    const onScan = () => this.withApp((app) => app.setValue(AppState, 'roomScanRequested', true));
    this.xrButton.addEventListener('click', launchXR);
    this.importBtn?.addEventListener('click', onImport);
    this.okBtn?.addEventListener('click', onOk);
    this.scanBtn?.addEventListener('click', onScan);
    this.cleanupFuncs.push(
      () => this.scanBtn?.removeEventListener('click', onScan),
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
    for (const el of [this.room, this.importBtn, this.drawBtn, this.okBtn, this.scanBtn, this.alignBtn, this.cornersBtn, this.exitButton])
      el?.setProperties({ display: 'none' });
    this.xrButton?.setProperties({ display: 'flex' });
    this.drawn = '';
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
    this.lockCard = false;
    const plan = appContext().session.store.plan;
    // Only while the plan has no real room yet (or while its place is restored: see update).
    const noReal = !plan.walls.some((w) => w.kind === 'existing');
    this.cardUp = noReal;
    this.drawn = '';
    this.xrButton?.setProperties({ display: 'none' });
    this.exitButton?.setProperties({ display: 'none' });
    if (!this.entity) return;
    setPanelActive(this.entity, false);
  }

  /** Card text and buttons for the Space Setup flow's state. */
  private drawState(app: Entity): void {
    const state = String(app.getValue(AppState, 'roomSetup') ?? 'off');
    const info = String(app.getValue(AppState, 'roomSetupInfo') ?? '');
    const canScan = !!app.getValue(AppState, 'roomScanAvailable');
    const key = `${state}:${info}:${canScan}:${roomState.ready}`;
    if (key === this.drawn) return;
    this.drawn = key;
    const card = setupCard(state, info, canScan, roomState.ready);
    this.heading?.setProperties({ text: card.heading });
    this.body?.setProperties({ text: card.body });
    this.room?.setProperties({ text: card.detail, display: card.detail ? 'flex' : 'none' });
    this.importBtn?.setProperties({ display: card.use ? 'flex' : 'none' });
    this.drawBtn?.setProperties({ display: card.draw ? 'flex' : 'none' });
    this.scanBtn?.setProperties({ display: card.scan ? 'flex' : 'none' });
    this.okBtn?.setProperties({ display: card.dismiss ? 'flex' : 'none' });
    this.okLabel?.setProperties({ text: card.dismiss });
  }

  private hideCard(): void {
    this.cardUp = false;
    if (this.entity) setPanelActive(this.entity, false);
  }

  update(): void {
    if (this.arFrames < 0) return;
    const app = this.queries.app.entities.values().next().value;
    if (!app || !this.entity?.object3D) return;
    // Re-entry first: while the plan's place is being restored, or is lost,
    // the card says so (whatever else is going on), until it is placed.
    const lock = String(app.getValue(AppState, 'roomLock') ?? 'off');
    const holding = lock === 'waiting-floor' || lock === 'restoring' || lock === 'lost';
    if (holding && app.getValue(AppState, 'tool') !== Tool.Align) {
      if (!this.cardUp || !this.lockCard) {
        this.cardUp = true;
        this.lockCard = true;
        this.placed = false;
      }
      this.arFrames++;
      this.drawLock(app, lock);
      return this.place();
    }
    if (this.lockCard) {
      // Placed again (or you are aligning): back to the normal start flow.
      this.lockCard = false;
      this.drawn = '';
      this.alignBtn?.setProperties({ display: 'none' });
      this.cornersBtn?.setProperties({ display: 'none' });
      if (holding || appContext().session.store.plan.walls.some((w) => w.kind === 'existing')) return this.hideCard();
    }
    if (!this.cardUp) return;
    this.arFrames++;
    // Picking any tool means you found the menu: the card has done its job.
    if ((app.getValue(AppState, 'tool') ?? Tool.None) !== Tool.None) {
      // You went your own way: the start flow is over (a room scan still in progress finishes by itself).
      if (app.getValue(AppState, 'roomSetup') !== 'scanning') app.setValue(AppState, 'roomSetup', 'done');
      return this.hideCard();
    }
    const plan = appContext().session.store.plan;
    if (plan.walls.some((w) => w.kind === 'existing')) return this.hideCard();
    if (app.getValue(AppState, 'roomSetup') === 'done') return this.hideCard();
    this.drawState(app);
    this.place();
  }

  private lockCard = false;

  /** The card while the plan's place is being restored, or is lost. */
  private drawLock(app: Entity, lock: string): void {
    const reason = String(app.getValue(AppState, 'roomLockReason') ?? '');
    const hasReference = !!appContext().session.store.plan.reference;
    const key = `lock:${lock}:${reason}:${hasReference}`;
    if (key === this.drawn) return;
    this.drawn = key;
    const lost = lock === 'lost';
    this.heading?.setProperties({ text: lost ? 'Put your plan back in place' : 'Restoring your room position' });
    this.cornersBtn?.setProperties({ display: lost && hasReference ? 'flex' : 'none' });
    this.body?.setProperties({
      text: lost
        ? `${reason} Match the saved plan to Quest’s walls${hasReference ? ' or mark your saved corners in order' : ''}. Your edits stay intact.`
        : 'Finding where your plan sits in this room. One moment.',
    });
    this.room?.setProperties({ display: 'none' });
    this.importBtn?.setProperties({ display: 'none' });
    this.drawBtn?.setProperties({ display: 'none' });
    this.scanBtn?.setProperties({ display: 'none' });
    this.okBtn?.setProperties({ display: 'none' });
    this.alignBtn?.setProperties({ display: lost ? 'flex' : 'none' });
  }

  /** Put the card in front of you once the head pose has settled, then leave it there. */
  private place(): void {
    if (!this.entity?.object3D) return;
    if (!this.placed && this.arFrames > 10) {
      this.placed = true;
      this.player.head.getWorldPosition(this.head);
      this.player.head.getWorldQuaternion(this.quat);
      this.fwd.set(0, 0, -1).applyQuaternion(this.quat);
      this.fwd.y = 0;
      if (this.fwd.lengthSq() < 1e-6) this.fwd.set(0, 0, -1);
      this.fwd.normalize();
      const o = this.entity.object3D;
      o.position.set(
        this.head.x + this.fwd.x * CARD_AHEAD_M,
        this.head.y - CARD_BELOW_M,
        this.head.z + this.fwd.z * CARD_AHEAD_M,
      );
      o.lookAt(this.head.x, this.head.y - CARD_BELOW_M, this.head.z);
      o.scale.setScalar(CARD_SCALE);
      setPanelActive(this.entity, true);
    }
  }
}
