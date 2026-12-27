import { say } from '../app/say.js';
import { hiddenPortalState } from './hidden-portals.js';
import { createSystem, Group, Matrix4, VisibilityState } from '@iwsdk/core';
import { upRotation, type Up } from '../core/capture.js';
import { captureObjectPose } from '../core/scanFit.js';
import { appContext } from '../app/context.js';
import { debugLog } from '../app/debug-report.js';
import { perfContext, splatWork } from '../app/perf-probe.js';
import { frameClock, planSpace, roomState } from '../app/plan-space.js';
import { describeSplatSettings, scanFrameRate, scanResolution, splatSettings } from './splat-settings.js';
import { CutSplats } from './cut-splats.js';
import { AppState, tourView } from '../app-state-component.js';
import { captureService } from './capture-service.js';
import { loadCaptureSplat } from './capture-store.js';
import { clearPruneCache } from './prune-cache.js';
import { previewState } from './preview-status.js';

/** Draw-state checks: a mode change after the draw state was set this frame would draw one frame stale. */
export const renderChecks = { lateModeChanges: 0 };

/** View-dependent colour (SH) kept: Hyperscape uses all 3 degrees and they visibly change the look. */
export const SH_DEGREE = 3;

type FoveationLayer = { fixedFoveation?: number | null };
/** Own only the active layer's override, restoring the runtime's previous value. */
export class SplatFoveation {
  private layer: FoveationLayer | null = null;
  private previous: number | null = 0;
  update(layer: FoveationLayer | null, active: boolean): void {
    if (this.layer && (this.layer !== layer || !active)) this.restore();
    if (!active || !layer || this.layer === layer) return;
    try {
      const previous = layer.fixedFoveation;
      if (typeof previous !== 'number' && previous !== null) return;
      layer.fixedFoveation = 1;
      this.previous = previous;
      this.layer = layer;
    } catch {
      /* Unsupported, read-only or ended XR layer. */
    }
  }
  restore(): void {
    const layer = this.layer;
    this.layer = null;
    if (layer)
      try {
        layer.fixedFoveation = this.previous;
      } catch {}
  }
}

/**
 * Shows the capture's splat (the photoreal scan) through see-through cuts,
 * placed exactly where the scan was lined up: splat and room mesh share the
 * capture's frame. Drawn by the cut-out renderer (CutSplats): each side of
 * the cuts gets a fixed, pre-sorted set, so nothing is sorted per frame.
 * The splat loads the first time a cut needs it.
 */
export class SplatSystem extends createSystem({
  app: { required: [AppState] },
}) {
  /** The splat, positioned like the scan: pose group > upright group > cut-out sets. */
  readonly root = new Group();
  private upright = new Group();
  private cuts = new CutSplats(this.upright);
  /** The capture the cut-out renderer has loaded. */
  private cutsFor = '';
  private mode: 'off' | 'reveal' = 'off';
  /** The capture's photo scan could not be loaded. */
  private failed = false;
  /** The frame this system last set the splat's visibility and pose. */
  private appliedFrame = -1;
  /** The frame rate asked for while the scan shows (and what to go back to). */
  /** The rate last asked for: the scan's (Hz) while it shows, 0 for the headset's fastest; null = not yet. */
  private rateShown: number | null = null;
  private rateSession: XRSession | null = null;
  private readonly foveation = new SplatFoveation();
  private readonly restoreFoveation = () => this.foveation.restore();

  get hiddenScan() {
    return this.cuts.hiddenScan;
  }
  /** What the scan gives in place of the hidden objects. */
  get hiddenFills() {
    return this.cuts.hidden;
  }
  init(): void {
    this.root.name = 'Splat';
    this.root.visible = false;
    this.root.add(this.upright);
    this.world.createTransformEntity(this.root);
    this.cuts.renderer = this.world.renderer;
    // Lower-resolution cut-outs draw their eye images here: this frame's XR cameras, nothing drawn yet.
    const scene = this.world.scene;
    const before = scene.onBeforeRender;
    scene.onBeforeRender = (...args: Parameters<typeof before>) => {
      before.apply(scene, args);
      this.cuts.prepareLowRes(args[0], args[2]);
    };
    const xr = this.world.renderer.xr;
    xr.addEventListener('sessionend', this.restoreFoveation);
    this.cleanupFuncs.push(() => {
      xr.removeEventListener('sessionend', this.restoreFoveation);
      this.foveation.restore();
      this.cuts.unload();
      scene.onBeforeRender = before;
    });
    debugLog.live.splatSettings = describeSplatSettings(splatSettings, scanResolution());
  }

  /** reveal: shown behind see-through windows (the RevealSystem's mask depth). off: not drawn. */
  setMode(mode: 'off' | 'reveal'): void {
    // The reveal decision must land before this frame's draw state is set (RevealSystem runs first).
    if (mode !== this.mode && this.appliedFrame === frameClock.n) {
      renderChecks.lateModeChanges++;
      debugLog.live.splatLateMode = renderChecks.lateModeChanges;
      if (renderChecks.lateModeChanges <= 3)
        console.info(`[splat] late mode change ${this.mode} -> ${mode} (drawn one frame stale)`);
    }
    this.mode = mode;
  }

  update(): void {
    const app = this.queries.app.entities.values().next().value;
    if (!app) return;
    if (app.getValue(AppState, 'pruneCacheClearRequested')) {
      app.setValue(AppState, 'pruneCacheClearRequested', false);
      void clearPruneCache().then(() => console.info('[cut-splats] saved prunings cleared'));
    }
    const capture = captureService.current;
    const inXR = this.world.visibilityState.peek() !== VisibilityState.NonImmersive;
    const pose = capture?.meta.pose ?? null;
    const captureKey = capture?.meta.storageId ?? capture?.meta.importedAt ?? '';
    // Nothing in room coordinates while the plan's place is restoring or lost.
    const wanted =
      inXR &&
      roomState.ready &&
      !!capture?.meta.hasSplat &&
      !!pose &&
      (hiddenPortalState.candidates.length > 0 ||
        this.mode !== 'off' ||
        ((app.getValue(AppState, 'revealCount') as number) ?? 0) > 0);
    if (!capture?.meta.hasSplat) {
      if (this.cutsFor) this.cuts.unload();
      this.cutsFor = '';
      this.failed = false;
    } else if (wanted && this.cutsFor !== captureKey) {
      this.cutsFor = captureKey;
      this.failed = false;
      const key = this.cutsFor;
      void this.cuts
        .load(key, () => loadCaptureSplat(capture.meta), SH_DEGREE)
        .then((ok) => {
          if (this.cutsFor !== key) return;
          if (ok) {
            this.setUpright(capture);
            // Hyperscape's RayQuadratic kernel, in the cut-out renderer.
            app.setValue(AppState, 'splatKernel', 'rayquad');
            debugLog.live.splatKernel = 'rayquad (own cut-out renderer)';
          } else {
            this.failed = true;
            say(this.queries.app.entities.values().next().value, 'The photo scan could not be shown on this device.');
          }
        });
    }
    const presentingRoom = tourView(app) === 'room';
    const shows = !presentingRoom && wanted && this.cuts.loaded && this.mode === 'reveal';
    const hidden = this.cuts.updateHidden(
      !presentingRoom && wanted && hiddenPortalState.regions.length > 0,
      pose,
      capture?.meta.analysis.floorY ?? 0,
      this.upright.quaternion,
      this.world.camera,
      planSpace,
    );
    this.root.visible = shows || hidden;
    const { session } = appContext();
    this.cuts.update(
      shows,
      session.displayPlan,
      pose,
      capture?.meta.analysis.floorY ?? 0,
      this.upright.quaternion,
      this.world.camera,
      planSpace,
    );
    perfContext.splatSet = this.cuts.shown.count
      ? `own ${this.cuts.shown.count.toLocaleString()} [${this.cuts.shown.combo}]`
      : '';
    this.appliedFrame = frameClock.n;
    const xr = this.world.renderer.xr;
    this.foveation.update(
      xr.getSession() ? (xr.getBaseLayer() as FoveationLayer | null) : null,
      (shows && this.cuts.shown.count > 0) || hidden,
    );
    this.frameRate(shows || hidden);
    perfContext.splat = shows ? this.mode : 'off';
    if (shows) splatWork.drawnFrames++;
    const st = this.failed ? 'failed' : this.cutsFor ? (this.cuts.loaded ? 'ready' : 'loading') : 'none';
    previewState.splat = st;
    app.setValue(AppState, 'splatState', st);
    app.setValue(AppState, 'splatLateModes', renderChecks.lateModeChanges);
    debugLog.live.splat = `${st}/${this.mode}`;
    if ((!shows && !hidden) || !capture || !pose) return;
    const o = captureObjectPose(appContext().transform, pose, capture.meta.analysis.floorY);
    this.root.position.set(o.x, o.y, o.z);
    this.root.rotation.set(0, o.rotY, 0);
  }

  /**
   * A steady rate while the scan is drawn (scanFrameRate: 90 by default, 72 at Full resolution),
   * the headset's fastest otherwise. Only on a change; the browser may refuse.
   */
  private frameRate(shown: boolean): void {
    const hz = scanFrameRate(splatSettings, scanResolution());
    const session = this.world.renderer.xr.getSession() as
      (XRSession & { supportedFrameRates?: Float32Array; updateTargetFrameRate?: (r: number) => Promise<void> }) | null;
    if (session !== this.rateSession) {
      // A new session starts at the browser's own rate.
      this.rateSession = session;
      this.rateShown = null;
    }
    if (!hz) return;
    const key = shown ? hz : 0;
    if (key === this.rateShown) return;
    if (!session?.updateTargetFrameRate || !session.supportedFrameRates?.length) return;
    this.rateShown = key;
    const rates = [...session.supportedFrameRates];
    const want = shown
      ? rates.reduce((best, r) => (Math.abs(r - hz) < Math.abs(best - hz) ? r : best), rates[0]!)
      : Math.max(...rates);
    session.updateTargetFrameRate(want).then(
      () => (debugLog.live.frameRate = `${want} Hz${shown ? ' (scan showing)' : ''}`),
      (err: unknown) => (debugLog.live.frameRate = `asked ${want} Hz, refused: ${String(err)}`),
    );
  }

  /** The capture's up axis to the scene's: the scan's own frame under its placement. */
  private setUpright(capture: { meta: { up: Up } }): void {
    const m = upRotation(capture.meta.up);
    this.upright.quaternion.setFromRotationMatrix(
      new Matrix4().set(m[0], m[1], m[2], 0, m[3], m[4], m[5], 0, m[6], m[7], m[8], 0, 0, 0, 0, 1),
    );
  }
}
