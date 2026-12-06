import { type Entity, createSystem, CustomBlending, Euler, GreaterDepth, Group, LessEqualDepth, Matrix4, OneFactor, OneMinusSrcAlphaFactor, Quaternion, Vector3, VisibilityState, type Material } from '@iwsdk/core';
import type { PackedSplats, SparkRenderer, SplatMesh } from '@sparkjsdev/spark';
import { decodeInWorker, SH_DEGREE, toPackedSplats } from './splat-pack.js';
import { gaussianVertexShader, rayquadFragmentShader, rayquadVertexShader } from './rayquad-shaders.js';
import { revealClip, withRevealClip } from './reveal-clip.js';
import { upRotation, type Up } from '../core/capture.js';
import { captureObjectPose } from '../core/scanFit.js';
import { appContext } from '../app/context.js';
import { debugLog } from '../app/debug-report.js';
import { perfContext, splatWork } from '../app/perf-probe.js';
import { frameClock, planSpace, roomState } from '../app/plan-space.js';
import { describeSplatSettings, splatSettings } from './splat-settings.js';
import { cutWindows } from './cut-windows.js';
import { CutSplats } from './cut-splats.js';
import { LatestJob } from './latest-job.js';
import { EYE_MAX_Y, EYE_MIN_Y, eyeSideOf, type VisRegion, type VisWindow } from '../core/splatVisibility.js';
import type { VisReply, VisRequest } from './splat-visibility.worker.js';
import { IDENTITY } from '../core/alignment.js';
import { faceAt, findRoomFaces, type RoomFace } from '../core/rooms.js';
import { wallEnds } from '../core/ops.js';
import { INCH_M } from '../core/units.js';

/** Draw-state checks: a mode change after the draw state was set this frame would draw one frame stale. */
export const renderChecks = { lateModeChanges: 0 };
import { AppState, Tool } from '../app-state-component.js';
import { captureService } from './capture-service.js';
import { loadCaptureSplat } from './capture-store.js';

type Spark = typeof import('@sparkjsdev/spark');
let sparkModule: Promise<Spark> | null = null;
/** The loaded Spark library, or null until the first splat is needed. */
export let spark: Spark | null = null;

/** Spark is big (it carries its own WebAssembly), so it loads only once a photo scan is needed. */
export function loadSpark(): Promise<Spark> {
  sparkModule ??= import('@sparkjsdev/spark').then((m) => (spark = m));
  return sparkModule;
}


/** Photo check shows the scan a little see-through, so the real walls show for comparison. */
const PHOTO_OPACITY = 0.8;

/**
 * Draws the capture's splat (the photoreal scan) with Spark, placed exactly
 * where the scan was lined up: splat and room mesh share the capture's frame.
 *
 * Loaded lazily, the first time something needs it, and only drawn while
 * needed: the photo check (whole splat over the room) or see-through cut-outs.
 * Spark shares the SDK's copy of three.js (one `three` in the bundle).
 */
export class SplatSystem extends createSystem({
  app: { required: [AppState] },
}) {
  /** The splat, positioned like the scan: pose group > upright group > SplatMesh. */
  readonly root = new Group();
  private upright = new Group();
  private spark: SparkRenderer | null = null;
  private mesh: SplatMesh | null = null;
  private loading = false;
  private loadedFor: string | null = null;
  private failed = false;

  init(): void {
    this.root.name = 'Splat';
    this.root.visible = false;
    this.root.add(this.upright);
    this.world.createTransformEntity(this.root);
    this.cleanupFuncs.push(
      captureService.subscribe((c) => {
        if (!c || c.meta.importedAt !== this.loadedFor) this.unload();
      }),
    );
  }

  private mode: 'off' | 'photo' | 'reveal' = 'off';

  /**
   * photo: the whole splat over the room, a little see-through so the real
   * walls show for comparison. reveal: only behind see-through windows (the
   * RevealSystem's mask depth). off: not drawn.
   */
  setMode(mode: 'off' | 'photo' | 'reveal'): void {
    // The reveal decision must land before this frame's draw state is set (RevealSystem runs first).
    if (mode !== this.mode && this.appliedFrame === frameClock.n) {
      renderChecks.lateModeChanges++;
      debugLog.live.splatLateMode = renderChecks.lateModeChanges;
      if (renderChecks.lateModeChanges <= 3) console.info(`[splat] late mode change ${this.mode} -> ${mode} (drawn one frame stale)`);
    }
    this.mode = mode;
  }
  /** The frame this system last set Spark's visibility, depth test and pose. */
  private appliedFrame = -1;

  /**
   * Spark draws in the opaque list right after the reveal masks (renderOrder),
   * so everything virtual draws over it. Blending stays on: premultiplied alpha.
   */
  private styleMaterial(): void {
    const m = this.spark?.material as Material | undefined;
    if (!m) return;
    m.transparent = false;
    m.blending = CustomBlending;
    m.blendSrc = OneFactor;
    m.blendDst = OneMinusSrcAlphaFactor;
    m.depthWrite = false;
    if (this.spark) this.spark.renderOrder = -99;
  }

  get ready(): boolean {
    return !!this.mesh && !!this.spark;
  }

  update(): void {
    const app = this.queries.app.entities.values().next().value;
    if (!app) return;
    const capture = captureService.current;
    const inXR = this.world.visibilityState.peek() !== VisibilityState.NonImmersive;
    // Photo check while lining up shows the candidate placement; see-through only ever the accepted one.
    const pose = this.mode === 'photo' && app.getValue(AppState, 'tool') === Tool.Scan ? captureService.shownPose() : (capture?.meta.pose ?? null);
    // Nothing in room coordinates while the plan's place is restoring or lost.
    const wanted = inXR && roomState.ready && !!capture?.meta.hasSplat && !!pose && (this.mode !== 'off' || this.needed(app));
    // Cut-outs draw with their own renderer; only photo check and X-ray (the whole scan, anywhere) need Spark.
    const cutPath = this.mode !== 'photo' && !cutWindows.xray;
    if (!capture?.meta.hasSplat) {
      if (this.cutsFor) this.cuts.unload();
      this.cutsFor = '';
    } else if (wanted && cutPath && this.cutsFor !== capture.meta.importedAt) {
      this.cutsFor = capture.meta.importedAt;
      const key = this.cutsFor;
      void this.cuts.load(key, () => loadCaptureSplat(), SH_DEGREE).then((ok) => {
        if (ok && this.cutsFor === key) {
          this.setUpright(capture);
          // Hyperscape's RayQuadratic kernel, in the cut-out renderer.
          this.queries.app.entities.values().next().value?.setValue(AppState, 'splatKernel', 'rayquad');
          debugLog.live.splatKernel = 'rayquad (own cut-out renderer)';
        }
        else if (!ok && this.cutsFor === key) this.say('The photo scan could not be shown on this device.');
      });
    }
    if (wanted && !cutPath && !this.mesh && !this.loading && !this.failed) void this.load();
    const sparkShows = wanted && !cutPath && this.ready && this.mode !== 'off';
    const cutShows = wanted && cutPath && this.cuts.loaded && this.mode === 'reveal';
    this.root.visible = sparkShows || cutShows;
    if (this.spark) {
      this.spark.visible = sparkShows;
      const m = this.spark.material as Material;
      m.depthFunc = this.mode === 'reveal' ? GreaterDepth : LessEqualDepth;
    }
    if (this.mesh) {
      this.mesh.visible = sparkShows;
      this.mesh.opacity = this.mode === 'photo' ? PHOTO_OPACITY : 1;
    }
    this.cuts.update(cutShows, appContext().session.store.plan, capture?.meta.pose ?? null, capture?.meta.analysis.floorY ?? 0, this.upright.quaternion, this.world.camera, planSpace);
    perfContext.splatSet = this.cuts.shown.count ? `own ${this.cuts.shown.count.toLocaleString()} [${this.cuts.shown.combo}]` : sparkShows ? `spark ${this.numSplats.toLocaleString()}` : '';
    this.appliedFrame = frameClock.n;
    this.frameRate(this.root.visible);
    perfContext.splat = this.root.visible ? this.mode : 'off';
    if (this.root.visible) splatWork.drawnFrames++;
    const sortAt = (this.spark as unknown as { lastSortTime?: number } | null)?.lastSortTime ?? 0;
    if (sortAt !== this.lastSort) {
      this.lastSort = sortAt;
      splatWork.sorts++;
    }
    const st = cutPath && this.cutsFor ? (this.cuts.loaded ? 'ready' : 'loading') : this.failed ? 'failed' : this.loading ? 'loading' : this.ready ? 'ready' : 'none';
    app.setValue(AppState, 'splatState', st);
    app.setValue(AppState, 'splatLateModes', renderChecks.lateModeChanges);
    debugLog.live.splat = `${st}/${this.mode}`;
    if (!this.root.visible || !capture || !pose) return;
    const o = captureObjectPose(appContext().transform, pose, capture.meta.analysis.floorY);
    this.root.position.set(o.x, o.y, o.z);
    this.root.rotation.set(0, o.rotY, 0);
  }

  /**
   * A steady 72 Hz while the scan is drawn (it can't hold 90 on a Quest 3),
   * the headset's fastest otherwise. Only on a change; the browser may refuse.
   */
  private frameRate(shown: boolean): void {
    const session = this.world.renderer.xr.getSession() as (XRSession & { supportedFrameRates?: Float32Array; updateTargetFrameRate?: (r: number) => Promise<void> }) | null;
    if (session !== this.rateSession) {
      // A new session starts at the browser's own rate.
      this.rateSession = session;
      this.rateShown = null;
    }
    if (shown === this.rateShown || !splatSettings.hz) return;
    if (!session?.updateTargetFrameRate || !session.supportedFrameRates?.length) return;
    this.rateShown = shown;
    const rates = [...session.supportedFrameRates];
    const want = shown ? rates.reduce((best, r) => (Math.abs(r - splatSettings.hz) < Math.abs(best - splatSettings.hz) ? r : best), rates[0]!) : Math.max(...rates);
    session.updateTargetFrameRate(want).then(
      () => (debugLog.live.frameRate = `${want} Hz${shown ? ' (scan showing)' : ''}`),
      (err: unknown) => (debugLog.live.frameRate = `asked ${want} Hz, refused: ${String(err)}`),
    );
  }

  /** The see-through cuts' own renderer (no Spark); Spark only loads for photo check and X-ray. */
  private cuts = new CutSplats(this.upright);
  private cutsFor = '';

  /** Something on screen wants the splat this frame. */
  private needed(app: { getValue: (c: typeof AppState, k: 'splatPhoto' | 'revealCount') => unknown }): boolean {
    return !!app.getValue(AppState, 'splatPhoto') || ((app.getValue(AppState, 'revealCount') as number) ?? 0) > 0;
  }

  private async load(): Promise<void> {
    const capture = captureService.current;
    if (!capture) return;
    this.loading = true;
    try {
      const [bytes, lib] = await Promise.all([loadCaptureSplat(), loadSpark()]);
      if (!bytes) throw new Error('no splat stored');
      // Hyperscape's own SPZ needs its own decoder and kernel (RayQuadratic);
      // any other SPZ is a standard Gaussian splat Spark reads itself.
      const decoded = await decodeInWorker(bytes.slice());
      const kernel = decoded.hyperscape ? 'rayquad' : 'gaussian';
      this.makeRenderer(lib, kernel);
      const t1 = performance.now();
      const lod = splatSettings.lod > 0;
      let lodMs = 0;
      let mesh: SplatMesh;
      if (decoded.hyperscape) {
        const packed = await toPackedSplats(lib, decoded.splats);
        // Level of detail: a tree of merged splats built on a worker once, so
        // each frame draws at most the budget (lod), finest where you look.
        if (lod) {
          const t = performance.now();
          await packed.createLodSplats();
          lodMs = performance.now() - t;
        }
        mesh = new lib.SplatMesh({ packedSplats: packed, lod });
      } else {
        mesh = new lib.SplatMesh({ fileBytes: bytes, fileName: 'capture.spz', lod });
      }
      await mesh.initialized;
      this.numSplats = mesh.splats?.getNumSplats() ?? 0;
      debugLog.live.splatLoad = `decode ${Math.round(decoded.ms)} ms (worker), pack ${Math.round(performance.now() - t1 - lodMs)} ms${lod ? `, LoD tree ${Math.round(lodMs)} ms` : ''}, ${this.numSplats.toLocaleString()} splats`;
      debugLog.live.splatSettings = describeSplatSettings(splatSettings);
      console.info(`[splat] ${kernel}: ${debugLog.live.splatLoad}`);
      mesh.maxSh = SH_DEGREE;
      debugLog.live.splatKernel = kernel;
      this.queries.app.entities.values().next().value?.setValue(AppState, 'splatKernel', kernel);
      this.setUpright(capture);
      this.upright.add(mesh);
      this.mesh = mesh;
      this.loadedFor = capture.meta.importedAt;
      // Only worth a word when the person asked to see it (photo check).
      if (this.mode === 'photo') this.say(`Photo scan loaded (${(mesh.splats?.getNumSplats() ?? 0).toLocaleString()} splats).`);
    } catch (err) {
      this.failed = true;
      console.error('[splat] could not load the photo scan', err);
      this.say('The photo scan could not be shown on this device.');
    } finally {
      this.loading = false;
    }
  }

  /** One Spark renderer per kind of splat (its shaders decide the kernel). */
  private makeRenderer(lib: Spark, kernel: 'rayquad' | 'gaussian'): void {
    if (this.spark && this.kernel === kernel) return;
    this.sparkEntity?.dispose();
    // Both kernels get see-through clipping (splats outside a window's view are dropped per eye).
    const s = splatSettings;
    // Quest limits (see splat-settings): drop faint and oversized splats, cap the
    // splat count with LoD, and spend detail where you look (foveation).
    const tuning = {
      maxStdDev: s.std,
      maxPixelRadius: s.px,
      minAlpha: s.alpha,
      minSortIntervalMs: s.sort,
      enableLod: s.lod > 0,
      ...(s.lod > 0 ? { lodSplatCount: s.lod } : {}),
      coneFov0: s.fov0,
      coneFov: s.fov,
      coneFoveate: s.fovea,
      behindFoveate: s.behind,
    };
    this.spark =
      kernel === 'rayquad'
        ? new lib.SparkRenderer({ renderer: this.world.renderer, vertexShader: withRevealClip(rayquadVertexShader), fragmentShader: rayquadFragmentShader, extraUniforms: revealClip, ...tuning })
        : new lib.SparkRenderer({ renderer: this.world.renderer, vertexShader: withRevealClip(gaussianVertexShader), extraUniforms: revealClip, ...tuning });
    this.spark.name = 'SparkRenderer';
    this.sparkEntity = this.world.createTransformEntity(this.spark);
    this.kernel = kernel;
    this.styleMaterial();
    instrumentSpark(this.spark);
  }
  private lastSort = 0;
  private numSplats = 0;
  /** The frame rate asked for while the scan shows (and what to go back to). */
  private rateShown: boolean | null = null;
  private rateSession: XRSession | null = null;
  private kernel: 'rayquad' | 'gaussian' | null = null;
  private sparkEntity: Entity | null = null;

  private unload(): void {
    if (this.mesh) {
      this.mesh.removeFromParent();
      this.mesh.dispose();
    }
    this.mesh = null;
    this.loadedFor = null;
    this.failed = false;
  }

  /** The capture's up axis to the scene's: the scan's own frame under its placement. */
  private setUpright(capture: { meta: { up?: Up } }): void {
    const m = upRotation(capture.meta.up ?? { axis: 1, sign: 1 });
    this.upright.quaternion.setFromRotationMatrix(new Matrix4().set(m[0], m[1], m[2], 0, m[3], m[4], m[5], 0, m[6], m[7], m[8], 0, 0, 0, 0, 1));
  }

  private say(message: string): void {
    const app = this.queries.app.entities.values().next().value;
    app?.setValue(AppState, 'message', message);
  }
}

/**
 * Count and time Spark's own work for the perf probe: its per-frame update
 * (which drives sorting) and the GPU depth readback a sort waits on. Wraps
 * the instance's methods; Spark itself is unchanged.
 */
function instrumentSpark(spark: unknown): void {
  const sp = spark as Record<string, unknown>;
  // How many times the scan is drawn per frame: 1 = both eyes in one pass, 2 = once per eye (everything twice).
  const mesh = spark as { onBeforeRender: (...a: unknown[]) => void };
  const before = mesh.onBeforeRender;
  mesh.onBeforeRender = function counted(this: unknown, ...args: unknown[]) {
    splatWork.draws++;
    return before.apply(this, args);
  };
  for (const [name, add] of [
    ['updateInternal', (ms: number) => ((splatWork.updates += 1), (splatWork.updateMs += ms))],
    ['readbackDepth', (ms: number) => ((splatWork.readbacks += 1), (splatWork.readbackMs += ms))],
  ] as const) {
    const fn = sp[name];
    if (typeof fn !== 'function') continue;
    sp[name] = function timed(this: unknown, ...args: unknown[]) {
      const t0 = performance.now();
      const out = (fn as (...a: unknown[]) => unknown).apply(this, args);
      if (out && typeof (out as Promise<unknown>).finally === 'function') return (out as Promise<unknown>).finally(() => add(performance.now() - t0));
      add(performance.now() - t0);
      return out;
    };
  }
}


