import { createSystem, VisibilityState, type Object3D } from '@iwsdk/core';
import { debugLog } from './debug-report.js';
import { systemTime } from './safe-systems.js';
import { roomPoseWork, roomState } from './plan-space.js';
import { textSpriteWork } from '../ui/text-sprite.js';
import { lighterSystems } from './lighter-systems.js';

/** Frames kept for the rolling numbers (about 10 s at 90 Hz). */
const RING = 1024;
/** How often a summary goes to the debug report's timeline, seconds. */
const SUMMARY_S = 2;
const MAX_TIMELINE = 90;

/** Splat work counters: frames the scan was drawn (splat system), draws and splats submitted (cut-out renderer). */
export const splatWork = { drawnFrames: 0, draws: 0, splatsDrawn: 0 };
/** What the scene is doing, for tagging each summary (the four measuring cases and turning away). */
export const perfContext = { splat: 'off', cutsInView: 0, cuts: 0, splatSet: '' };
/** Cut-out window rebuilds (wall-slab estimate included), filled by the reveal system. */
export const revealWork = { rebuilds: 0, ms: 0, worstMs: 0 };

type TimerExt = { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number };

/**
 * Frame timing for measuring on the headset: frame intervals (average, 95th
 * percentile, worst, spikes), main-thread time in the whole XR frame callback
 * ("cpu frame": close to the interval means the main thread sets the pace,
 * well under it means the GPU or compositor does), CPU in system updates and
 * in the render call,
 * GPU time where the browser gives timer queries, and the photo scan's work
 * (draws and splats submitted). Every two seconds in AR it writes
 * one tagged line (splat mode, cuts in view) to the debug report's
 * Performance timeline and the console, so a walk through the four cases
 * reads as a timeline afterwards. No allocations per frame.
 */
export class PerfProbeSystem extends createSystem({}) {
  private ring = new Float32Array(RING);
  private sorted = new Float32Array(RING);
  private n = 0;
  private head = 0;
  private sinceSummary = 0;
  private renderMs = 0;
  /** Main-thread JS in the XR frame callbacks (everything the app runs each frame), and how many. */
  private jsMs = 0;
  private jsWorst = 0;
  private jsFrames = 0;
  /** The ECS update (systems plus the ECS's own work), inside the frame callback. */
  private ecsMs = 0;
  private patchedSession: XRSession | null = null;
  private gpuMs = 0;
  private gpuSamples = 0;
  private frames = 0;
  private gl: WebGL2RenderingContext | null = null;
  private timer: TimerExt | null = null;
  private query: WebGLQuery | null = null;
  private queryOpen = false;
  private queryPending = false;
  // Flash probe: frames that drew far less than usual (or weren't drawn at
  // all), and which objects near the top of the scene flipped visibility.
  private rendersThisFrame = 0;
  private callsThisFrame = 0;
  private callsRef = 0;
  private callsMaxWin = 0;
  private thinFrames = 0;
  private unrenderedFrames = 0;
  private doubleFrames = 0;
  private lastVis = new Map<Object3D, boolean>();
  private flips = new Map<string, number>();
  private visState = '';
  private visChanges = 0;

  init(): void {
    const renderer = this.world.renderer;
    this.gl = renderer.getContext() as WebGL2RenderingContext;
    this.timer = this.gl.getExtension('EXT_disjoint_timer_query_webgl2') as TimerExt | null;
    debugLog.live.gpuTimer = this.timer ? 'yes' : 'no';
    // The whole frame callback, not only systems and render: wrap the session's requestAnimationFrame,
    // which three calls again each frame.
    const xr = renderer.xr;
    const onStart = () => this.timeFrames(xr.getSession());
    xr.addEventListener('sessionstart', onStart);
    this.cleanupFuncs.push(() => xr.removeEventListener('sessionstart', onStart));
    this.timeFrames(xr.getSession());
    const world = this.world as unknown as { update: (delta: number, time: number) => void };
    const update = world.update;
    world.update = (delta: number, time: number) => {
      const t = performance.now();
      try {
        update.call(world, delta, time);
      } finally {
        this.ecsMs += performance.now() - t;
      }
    };
    this.cleanupFuncs.push(() => (world.update = update));
    // Time the main scene's render (CPU submission, and GPU where possible)
    // from the scene's own before/after hooks, whichever path renders it.
    const scene = this.world.scene;
    const before = scene.onBeforeRender;
    const after = scene.onAfterRender;
    let t0 = 0;
    scene.onBeforeRender = (...args: Parameters<typeof before>) => {
      t0 = performance.now();
      this.beginGpu();
      before.apply(scene, args);
    };
    scene.onAfterRender = (...args: Parameters<typeof after>) => {
      after.apply(scene, args);
      this.rendersThisFrame++;
      this.callsThisFrame += renderer.info.render.calls;
      this.endGpu();
      this.renderMs += performance.now() - t0;
    };
  }

  private timeFrames(session: XRSession | null): void {
    if (!session || session === this.patchedSession) return;
    this.patchedSession = session;
    const raf = session.requestAnimationFrame.bind(session);
    // One wrapper for the session's life; the callback three passes is the same function every frame.
    let inner: XRFrameRequestCallback | null = null;
    const timed: XRFrameRequestCallback = (time, frame) => {
      const t0 = performance.now();
      try {
        inner!(time, frame);
      } finally {
        const ms = performance.now() - t0;
        this.jsMs += ms;
        this.jsFrames++;
        if (ms > this.jsWorst) this.jsWorst = ms;
      }
    };
    session.requestAnimationFrame = (callback: XRFrameRequestCallback) => {
      inner = callback;
      return raf(timed);
    };
  }

  private beginGpu(): void {
    const gl = this.gl;
    if (!gl || !this.timer || this.queryOpen || this.queryPending) return;
    this.query ??= gl.createQuery();
    if (!this.query) return;
    gl.beginQuery(this.timer.TIME_ELAPSED_EXT, this.query);
    this.queryOpen = true;
  }

  private endGpu(): void {
    const gl = this.gl;
    if (!gl || !this.timer || !this.queryOpen) return;
    gl.endQuery(this.timer.TIME_ELAPSED_EXT);
    this.queryOpen = false;
    this.queryPending = true;
  }

  /** Collect a finished GPU timing (they arrive a frame or two later). */
  private pollGpu(): void {
    const gl = this.gl;
    if (!gl || !this.timer || !this.queryPending || !this.query) return;
    if (!gl.getQueryParameter(this.query, gl.QUERY_RESULT_AVAILABLE)) return;
    const disjoint = gl.getParameter(this.timer.GPU_DISJOINT_EXT);
    const ns = gl.getQueryParameter(this.query, gl.QUERY_RESULT) as number;
    this.queryPending = false;
    if (disjoint) return;
    this.gpuMs += ns / 1e6;
    this.gpuSamples++;
  }

  update(delta: number): void {
    this.pollGpu();
    const vis = this.world.visibilityState.peek();
    if (vis !== this.visState) {
      if (this.visState) this.visChanges++;
      this.visState = vis;
    }
    if (vis === VisibilityState.NonImmersive) {
      this.rendersThisFrame = this.callsThisFrame = 0;
      return;
    }
    this.flashProbe();
    this.ring[this.head] = delta * 1000;
    this.head = (this.head + 1) % RING;
    this.n = Math.min(RING, this.n + 1);
    this.frames++;
    this.sinceSummary += delta;
    if (this.sinceSummary >= SUMMARY_S) this.summarise();
  }

  /** Last frame's render: drawn at all, drawn twice, or drawn thin; and visibility flips this frame. */
  private flashProbe(): void {
    if (this.rendersThisFrame === 0) this.unrenderedFrames++;
    else if (this.rendersThisFrame > 1) this.doubleFrames++;
    else if (this.callsRef > 6 && this.callsThisFrame < this.callsRef * 0.3) this.thinFrames++;
    if (this.callsThisFrame > this.callsMaxWin) this.callsMaxWin = this.callsThisFrame;
    this.rendersThisFrame = 0;
    this.callsThisFrame = 0;
    this.walk(this.world.scene, 0);
  }
  private walked = 0;
  private walk(o: Object3D, depth: number): void {
    if (depth === 0) this.walked = 0;
    for (const c of o.children) {
      if (++this.walked > 3000) return;
      const was = this.lastVis.get(c);
      if (was !== undefined && was !== c.visible) {
        const name = c.name || c.type;
        this.flips.set(name, (this.flips.get(name) ?? 0) + 1);
      }
      if (was !== c.visible) this.lastVis.set(c, c.visible);
      if (depth < 4 && c.children.length) this.walk(c, depth + 1);
    }
  }
  private flipSummary(): string {
    let total = 0;
    const top: [string, number][] = [];
    for (const [name, n] of this.flips) {
      total += n;
      top.push([name, n]);
    }
    top.sort((a, b) => b[1] - a[1]);
    this.flips.clear();
    return total
      ? `${total} (${top
          .slice(0, 4)
          .map(([k, n]) => `${k} ${n}`)
          .join(', ')})`
      : '0';
  }

  private summarise(): void {
    const frames = Math.max(1, this.frames);
    // This window's intervals are the last `frames` entries of the ring.
    const k = Math.min(frames, this.n);
    for (let i = 0; i < k; i++) this.sorted[i] = this.ring[(this.head - 1 - i + RING) % RING]!;
    const win = this.sorted.subarray(0, k).sort();
    let sum = 0;
    for (let i = 0; i < k; i++) sum += win[i]!;
    const avg = sum / k;
    const p95 = win[Math.min(k - 1, Math.floor(k * 0.95))]!;
    const worst = win[k - 1]!;
    const median = win[Math.floor(k / 2)]!;
    let spikes = 0;
    for (let i = 0; i < k; i++) if (win[i]! > median * 1.5 && win[i]! > 16) spikes++;
    const tops: [string, number][] = [];
    for (const [name, ms] of systemTime.byName) tops.push([name, ms]);
    tops.sort((a, b) => b[1] - a[1]);
    const top = tops
      .slice(0, 3)
      .map(([name, ms]) => `${name.replace(/System$/, '')} ${(ms / frames).toFixed(1)}`)
      .join(', ');
    const ren = this.renderMs / frames;
    const jsAvg = this.jsFrames ? this.jsMs / this.jsFrames : 0;
    const ecs = this.ecsMs / frames;
    // The rest of the callback: XR input sampling, camera and layer updates, three's own work outside the ECS.
    const js = this.jsFrames
      ? `${jsAvg.toFixed(1)} (worst ${this.jsWorst.toFixed(1)}; ecs ${ecs.toFixed(1)}, render ${ren.toFixed(1)}, other ${Math.max(0, jsAvg - ecs - ren).toFixed(1)})`
      : 'n/a';
    const sys = systemTime.total / frames;
    const gpu = this.gpuSamples ? (this.gpuMs / this.gpuSamples).toFixed(1) : 'n/a';
    const sw = splatWork;
    const line =
      `${new Date().toISOString().slice(11, 19)} [splat ${perfContext.splat}, cuts ${perfContext.cutsInView}/${perfContext.cuts} in view] ` +
      `frame ${avg.toFixed(1)} p95 ${p95.toFixed(1)} worst ${worst.toFixed(1)} spikes ${spikes} | ` +
      `cpu frame ${js}, systems ${sys.toFixed(1)} (most: ${top}), panels ${lighterSystems.documentsUpdated} of ${lighterSystems.documents} updated | gpu ${gpu} | ` +
      `splat drawn ${sw.drawnFrames}/${frames} frames${perfContext.splatSet ? ` (${perfContext.splatSet})` : ''}${sw.drawnFrames ? `, ${(sw.draws / sw.drawnFrames).toFixed(1)} draws/frame (1 = both eyes in one pass)` : ''}${sw.draws && sw.splatsDrawn ? `, ${Math.round(sw.splatsDrawn / sw.draws).toLocaleString()} splats/draw` : ''} | ` +
      `cut rebuilds ${revealWork.rebuilds} (${revealWork.ms.toFixed(1)}, worst ${revealWork.worstMs.toFixed(1)}) | ` +
      `room pose moves ${roomPoseWork.moves} (worst ${roomPoseWork.worstJumpMm.toFixed(1)} mm) [${roomState.status}] | ` +
      `flash: thin ${this.thinFrames}, undrawn ${this.unrenderedFrames}, twice ${this.doubleFrames}, calls ~${this.callsRef.toFixed(0)}, ` +
      `visibility flips ${this.flipSummary()}, xr visibility changes ${this.visChanges} | ` +
      `labels made ${textSpriteWork.created}, reused ${textSpriteWork.reused}, redrawn ${textSpriteWork.redrawn}, textures ${textSpriteWork.textures}`;
    debugLog.perf.push(line);
    if (debugLog.perf.length > MAX_TIMELINE) debugLog.perf.shift();
    debugLog.live.perf = `frame ${avg.toFixed(1)}/${p95.toFixed(1)}/${worst.toFixed(1)} ms`;
    console.info(`[perf] ${line}`);
    this.sinceSummary = 0;
    this.frames = 0;
    // The next window's "usual" draw count: most of this window's peak (median is costlier; a thin frame is under half).
    this.callsRef = this.callsMaxWin * 0.8;
    this.callsMaxWin = 0;
    if (this.lastVis.size > 6000) this.lastVis.clear(); // objects come and go; don't hold the dead ones forever
    this.thinFrames = this.unrenderedFrames = this.doubleFrames = this.visChanges = 0;
    this.renderMs = 0;
    this.jsMs = this.jsWorst = this.jsFrames = this.ecsMs = 0;
    this.gpuMs = 0;
    this.gpuSamples = 0;
    systemTime.total = 0;
    systemTime.byName.clear();
    sw.drawnFrames = sw.draws = sw.splatsDrawn = 0;
    revealWork.rebuilds = revealWork.ms = revealWork.worstMs = 0;
    roomPoseWork.moves = 0;
    roomPoseWork.worstJumpMm = 0;
  }
}
