import { type Entity, createSystem, CustomBlending, Euler, GreaterDepth, Group, LessEqualDepth, Matrix4, OneFactor, OneMinusSrcAlphaFactor, Quaternion, Vector3, VisibilityState, type Material } from '@iwsdk/core';
import type { PackedSplats, SparkRenderer, SplatMesh } from '@sparkjsdev/spark';
import { decodeInWorker, SH_DEGREE, toPackedSplats } from './splat-pack.js';
import { gaussianVertexShader, rayquadFragmentShader, rayquadVertexShader } from './rayquad-shaders.js';
import { revealClip, withRevealClip } from './reveal-clip.js';
import { upRotation } from '../core/capture.js';
import { captureObjectPose } from '../core/scanFit.js';
import { appContext } from '../app/context.js';
import { debugLog } from '../app/debug-report.js';
import { perfContext, splatWork } from '../app/perf-probe.js';
import { frameClock, planSpace, roomState } from '../app/plan-space.js';
import { describeSplatSettings, splatSettings } from './splat-settings.js';
import { cutWindows } from './cut-windows.js';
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
    if (wanted && !this.mesh && !this.loading && !this.failed) void this.load();
    this.root.visible = wanted && this.ready && this.mode !== 'off';
    if (this.spark) {
      this.spark.visible = this.root.visible;
      const m = this.spark.material as Material;
      m.depthFunc = this.mode === 'reveal' ? GreaterDepth : LessEqualDepth;
    }
    if (this.mesh) this.mesh.opacity = this.mode === 'photo' ? PHOTO_OPACITY : 1;
    this.updateCutSplats(capture?.meta.analysis.floorY ?? 0, capture?.meta.pose ?? null);
    this.appliedFrame = frameClock.n;
    this.frameRate(this.root.visible);
    perfContext.splat = this.root.visible ? this.mode : 'off';
    if (this.root.visible) splatWork.drawnFrames++;
    const sortAt = (this.spark as unknown as { lastSortTime?: number } | null)?.lastSortTime ?? 0;
    if (sortAt !== this.lastSort) {
      this.lastSort = sortAt;
      splatWork.sorts++;
    }
    const st = this.failed ? 'failed' : this.loading ? 'loading' : this.ready ? 'ready' : 'none';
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

  /**
   * See-through cuts draw only the splats they can show (see splatVisibility),
   * one set per combination of sides you can be on: for each cut, only what is
   * beyond it from where you stand. Your current combination is built first,
   * then (in the background) every one a single wall crossing away, so walking
   * through a cut swaps sets at once. Sets are worked out on a worker whenever
   * the cuts, the scan's placement or the walls change. Photo check, X-ray
   * and a combination not built yet draw the whole scan.
   */
  private updateCutSplats(floorY: number, pose: { x: number; y: number; yaw: number } | null): void {
    const base = this.mesh && this.full && this.centers && pose && cutWindows.windows.length > 0 ? this.cutRequestKey(pose, floorY) : '';
    if (base !== this.cutBase) {
      // New cuts, placement or walls: every set is out of date.
      this.cutBase = base;
      this.cutQueued = '';
      this.cutJobs.cancel();
      for (const e of this.cutSets.values()) {
        e.mesh.removeFromParent();
        e.mesh.dispose();
      }
      this.cutSets.clear();
      this.cutToPlan = base ? this.splatToPlan(pose!, floorY) : null;
    }
    let combo = '';
    if (base && this.region && this.centers && this.cutToPlan) {
      combo = this.eyeCombo();
      const job = (c: string): CutJob => ({
        base,
        combo: c,
        toPlan: this.cutToPlan!,
        windows: cutWindows.windows.map((w, i) => {
          const side = c[i] === '+' ? 1 : -1;
          const room = this.roomRegion(w, side);
          return { ...w, outline: w.outline.map((p) => ({ ...p })), eyeSide: side, ...(room ? { eyeRegion: room } : {}) };
        }),
        region: { ...this.region! },
        centers: this.centers!,
        opacity: this.opacity ?? undefined,
      });
      if (!this.cutSets.has(combo)) {
        if (this.cutQueued !== combo) {
          this.cutQueued = combo;
          this.cutJobs.want(job(combo));
        }
      } else if (!this.cutJobs.busy) {
        // Ready for the next crossing: each combination one wall away.
        for (let i = 0; i < combo.length; i++) {
          const next = combo.slice(0, i) + (combo[i] === '+' ? '-' : '+') + combo.slice(i + 1);
          if (!this.cutSets.has(next)) {
            if (this.cutQueued !== next) {
              this.cutQueued = next;
              this.cutJobs.want(job(next));
            }
            break;
          }
        }
      }
    }
    const set = combo ? this.cutSets.get(combo) : undefined;
    const useCut = this.mode === 'reveal' && !cutWindows.xray && !!set;
    for (const [c, e] of this.cutSets) e.mesh.visible = useCut && c === combo;
    if (this.mesh) this.mesh.visible = !useCut;
    if (set) debugLog.live.splatCut = set.note;
    perfContext.splatSet = useCut ? `cut ${set!.count.toLocaleString()} [${combo}]` : `whole ${this.numSplats.toLocaleString()}`;
  }

  /**
   * Where you can stand on one side of a cut: the enclosed room just beyond
   * that wall face (its clear floor's box), or null for the whole basement
   * when no room closes there.
   */
  private roomRegion(w: VisWindow, side: 1 | -1): VisRegion | null {
    let u0 = Infinity, u1 = -Infinity;
    for (const p of w.outline) {
      u0 = Math.min(u0, p.u);
      u1 = Math.max(u1, p.u);
    }
    const u = (u0 + u1) / 2;
    const a = side > 0 ? w.b1 + 0.3 : w.b0 - 0.3;
    const x = w.ox + w.dx * u - w.dz * a;
    const z = w.oz + w.dz * u + w.dx * a;
    const face = faceAt(this.faces, { x: x / INCH_M, y: z / INCH_M });
    if (!face || face.inner.length < 3) return null;
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const p of face.inner) {
      minX = Math.min(minX, p.x * INCH_M);
      maxX = Math.max(maxX, p.x * INCH_M);
      minZ = Math.min(minZ, p.y * INCH_M);
      maxZ = Math.max(maxZ, p.y * INCH_M);
    }
    const m = 0.1;
    return { minX: minX - m, maxX: maxX + m, minY: EYE_MIN_Y, maxY: EYE_MAX_Y, minZ: minZ - m, maxZ: maxZ + m };
  }

  /** Which side of each cut the head is on, '+' or '-' per cut (see eyeSideOf). */
  private eyeCombo(): string {
    const head = this.world.camera.getWorldPosition(this.tmpHead);
    planSpace.updateMatrixWorld();
    const p = planSpace.worldToLocal(head);
    let combo = '';
    for (const w of cutWindows.windows) combo += eyeSideOf(w, p.x, p.z) > 0 ? '+' : '-';
    return combo;
  }
  private tmpHead = new Vector3();

  private cutRequestKey(pose: { x: number; y: number; yaw: number }, floorY: number): string {
    const plan = appContext().session.store.plan;
    if (plan.updatedAt !== this.regionAt) {
      this.regionAt = plan.updatedAt;
      this.region = eyeRegion(plan);
      this.faces = findRoomFaces(plan);
      // Rooms count too: a wall moved inside the basement changes where you can stand on each side of a cut.
      this.regionKey = `${this.region ? Object.values(this.region).map((v) => v.toFixed(2)).join(',') : 'none'};${this.faces.map((f) => f.key).join('/')}`;
    }
    return `${cutWindows.key}|${this.regionKey}|${pose.x},${pose.y},${pose.yaw},${floorY}`;
  }

  /** The splat's own frame to plan-space meters (the scan's placement with the room pose left out). */
  private splatToPlan(pose: { x: number; y: number; yaw: number }, floorY: number): number[] {
    const o = captureObjectPose(IDENTITY, pose, floorY);
    return new Matrix4()
      .compose(new Vector3(o.x, o.y, o.z), new Quaternion().setFromEuler(new Euler(0, o.rotY, 0)), new Vector3(1, 1, 1))
      .multiply(new Matrix4().makeRotationFromQuaternion(this.upright.quaternion))
      .elements.slice();
  }

  /** One visibility job on the worker: its reply, then the smaller set built from it (if still current). */
  private async runCut(job: CutJob, current: () => boolean): Promise<void> {
    this.cutWorker ??= new Worker(new URL('./splat-visibility.worker.ts', import.meta.url), { type: 'module' });
    const worker = this.cutWorker;
    const id = ++this.cutId;
    try {
      const reply = await new Promise<VisReply>((resolve, reject) => {
        worker.onmessage = (e: MessageEvent<VisReply>) => (e.data.id === id ? resolve(e.data) : undefined);
        worker.onerror = (e) => reject(e);
        this.cutAbort = () => reject(new Error('capture unloaded'));
        const req: VisRequest = { id, centers: job.centers, toPlan: job.toPlan, windows: job.windows, region: job.region, opacity: job.opacity };
        worker.postMessage(req);
      });
      this.cutAbort = null;
      if (!current() || job.base !== this.cutBase) return;
      await this.applyCut(job, reply.indices, reply.ms, current);
    } finally {
      if (this.cutQueued === job.combo) this.cutQueued = '';
    }
  }

  /** Copy the chosen splats (base and every colour-detail band) into a smaller set for this side combination. */
  private async applyCut(job: CutJob, indices: Uint32Array, ms: number, current: () => boolean): Promise<void> {
    const lib = spark;
    const full = this.full;
    const still = () => current() && job.base === this.cutBase && !!this.mesh;
    if (!lib || !full || !still()) return;
    const t0 = performance.now();
    const n = indices.length;
    const subset = new lib.PackedSplats({ maxSplats: Math.max(1, n), splatEncoding: full.splatEncoding });
    const dst = subset.ensureSplats(Math.max(1, n));
    const src = full.packedArray!;
    for (let i = 0; i < n; i++) {
      const j = indices[i]! * 4;
      dst.set(src.subarray(j, j + 4), i * 4);
    }
    for (const [level, words] of [[1, 2], [2, 4], [3, 4]] as const) {
      const from = full.extra[`sh${level}`] as Uint32Array | undefined;
      if (!from) continue;
      const to = subset.ensureSplatsSh(level, Math.max(1, n));
      for (let i = 0; i < n; i++) {
        const j = indices[i]! * words;
        to.set(from.subarray(j, j + words), i * words);
      }
    }
    subset.numSplats = n;
    subset.needsUpdate = true;
    // Still over the budget: give the smaller set its own level of detail.
    const lod = splatSettings.lod > 0 && n > splatSettings.lod;
    if (lod) await subset.createLodSplats();
    if (!still()) return subset.dispose();
    const mesh = new lib.SplatMesh({ packedSplats: subset, lod });
    await mesh.initialized;
    if (!still()) {
      mesh.dispose();
      return;
    }
    mesh.maxSh = SH_DEGREE;
    mesh.visible = false;
    this.upright.add(mesh);
    const share = this.numSplats ? Math.round((n / this.numSplats) * 100) : 0;
    const note = `${n.toLocaleString()} of ${this.numSplats.toLocaleString()} splats (${share}%) for sides [${job.combo}] of ${job.windows.length} cut(s); found in ${Math.round(ms)} ms (worker), built in ${Math.round(performance.now() - t0)} ms${lod ? ' with LoD' : ''}`;
    this.cutSets.set(job.combo, { mesh, count: n, note });
    console.info(`[splat] cut set: ${note}`);
  }
  private full: PackedSplats | null = null;
  private centers: Float32Array | null = null;
  private opacity: Float32Array | null = null;
  /** The enclosed rooms (wall graph faces), for each cut's standing area; from the same plan as region. */
  private faces: RoomFace[] = [];
  /** Built sets, by side combination ('+-' etc.), for the current cuts (cutBase). */
  private cutSets = new Map<string, { mesh: SplatMesh; count: number; note: string }>();
  private cutBase = '';
  private cutQueued = '';
  private cutToPlan: number[] | null = null;
  private cutWorker: Worker | null = null;
  private cutJobs = new LatestJob<CutJob>((job, current) => this.runCut(job, current));
  private cutId = 0;
  /** Ends the wait for a worker reply when the worker is stopped. */
  private cutAbort: (() => void) | null = null;
  private region: VisRegion | null = null;
  private regionAt = '';
  private regionKey = '';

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
        // Kept to cut the scan down to what the see-through cuts can show.
        this.full = packed;
        this.centers = decoded.splats.centers;
        this.opacity = decoded.splats.opacity;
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
      const m = upRotation(capture.meta.up ?? { axis: 1, sign: 1 });
      this.upright.quaternion.setFromRotationMatrix(new Matrix4().set(m[0], m[1], m[2], 0, m[3], m[4], m[5], 0, m[6], m[7], m[8], 0, 0, 0, 0, 1));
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
    for (const e of this.cutSets.values()) {
      e.mesh.removeFromParent();
      e.mesh.dispose();
    }
    this.cutSets.clear();
    this.full = null;
    this.centers = null;
    this.opacity = null;
    this.cutBase = this.cutQueued = '';
    this.cutToPlan = null;
    // Stop the old capture's job outright, so the next capture starts its own at once.
    this.cutJobs.cancel();
    this.cutAbort?.();
    this.cutAbort = null;
    this.cutWorker?.terminate();
    this.cutWorker = null;
    this.loadedFor = null;
    this.failed = false;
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

/**
 * Where eyes can be: inside the real walls' footprint (plan-space meters,
 * a little margin), kneeling to standing height. Null with no real walls
 * (then the whole scan is drawn).
 */
function eyeRegion(plan: Parameters<typeof wallEnds>[0] & { walls: { kind?: string }[] }): VisRegion | null {
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const w of plan.walls as Parameters<typeof wallEnds>[1][]) {
    if ((w as { kind?: string }).kind !== 'existing') continue;
    const { a, b } = wallEnds(plan, w);
    for (const p of [a, b]) {
      minX = Math.min(minX, p.x * INCH_M);
      maxX = Math.max(maxX, p.x * INCH_M);
      minZ = Math.min(minZ, p.y * INCH_M);
      maxZ = Math.max(maxZ, p.y * INCH_M);
    }
  }
  if (!Number.isFinite(minX)) return null;
  const m = 0.3;
  return { minX: minX - m, maxX: maxX + m, minY: EYE_MIN_Y, maxY: EYE_MAX_Y, minZ: minZ - m, maxZ: maxZ + m };
}

/** A visibility job with every input it needs (see LatestJob). */
interface CutJob {
  /** The cuts, placement and walls it was asked for, and which side of each cut ('+' / '-'). */
  base: string;
  combo: string;
  toPlan: number[];
  windows: VisWindow[];
  region: VisRegion;
  centers: Float32Array;
  opacity?: Float32Array;
}
