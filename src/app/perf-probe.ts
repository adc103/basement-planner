import { createSystem, VisibilityState } from '@iwsdk/core';
import { debugLog } from './debug-report.js';
import { systemTime } from './safe-systems.js';
import { roomPoseWork, roomState } from './plan-space.js';

/** Frames kept for the rolling numbers (about 10 s at 90 Hz). */
const RING = 1024;
/** How often a summary goes to the debug report's timeline, seconds. */
const SUMMARY_S = 2;
const MAX_TIMELINE = 90;

/** Splat work counters the splat system fills in (see instrumentSpark). */
export const splatWork = { updates: 0, updateMs: 0, sorts: 0, readbackMs: 0, readbacks: 0, drawnFrames: 0 };
/** What the scene is doing, for tagging each summary (the four measuring cases and turning away). */
export const perfContext = { splat: 'off', cutsInView: 0, cuts: 0 };
/** Cut-out window rebuilds (wall-slab estimate included), filled by the reveal system. */
export const revealWork = { rebuilds: 0, ms: 0, worstMs: 0 };

type TimerExt = { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number };

/**
 * Frame timing for measuring on the headset: frame intervals (average, 95th
 * percentile, worst, spikes), CPU in system updates and in the render call,
 * GPU time where the browser gives timer queries, and the photo scan's work
 * (Spark updates, depth readbacks, sorts). Every two seconds in AR it writes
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
  private gpuMs = 0;
  private gpuSamples = 0;
  private frames = 0;
  private gl: WebGL2RenderingContext | null = null;
  private timer: TimerExt | null = null;
  private query: WebGLQuery | null = null;
  private queryOpen = false;
  private queryPending = false;

  init(): void {
    const renderer = this.world.renderer;
    this.gl = renderer.getContext() as WebGL2RenderingContext;
    this.timer = this.gl.getExtension('EXT_disjoint_timer_query_webgl2') as TimerExt | null;
    debugLog.live.gpuTimer = this.timer ? 'yes' : 'no';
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
      this.endGpu();
      this.renderMs += performance.now() - t0;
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
    if (this.world.visibilityState.peek() === VisibilityState.NonImmersive) return;
    this.ring[this.head] = delta * 1000;
    this.head = (this.head + 1) % RING;
    this.n = Math.min(RING, this.n + 1);
    this.frames++;
    this.sinceSummary += delta;
    if (this.sinceSummary >= SUMMARY_S) this.summarise();
  }

  private summarise(): void {
    const secs = this.sinceSummary;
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
    let top = '';
    let topMs = 0;
    for (const [name, ms] of systemTime.byName) if (ms > topMs) (topMs = ms), (top = name);
    const sys = systemTime.total / frames;
    const ren = this.renderMs / frames;
    const gpu = this.gpuSamples ? (this.gpuMs / this.gpuSamples).toFixed(1) : 'n/a';
    const sw = splatWork;
    const line =
      `${new Date().toISOString().slice(11, 19)} [splat ${perfContext.splat}, cuts ${perfContext.cutsInView}/${perfContext.cuts} in view] ` +
      `frame ${avg.toFixed(1)} p95 ${p95.toFixed(1)} worst ${worst.toFixed(1)} spikes ${spikes} | ` +
      `cpu systems ${sys.toFixed(1)} (most: ${top.replace(/System$/, '')} ${(topMs / frames).toFixed(1)}) render ${ren.toFixed(1)} | gpu ${gpu} | ` +
      `splat drawn ${sw.drawnFrames}/${frames} frames, updates ${(sw.updates / secs).toFixed(1)}/s ${sw.updates ? (sw.updateMs / sw.updates).toFixed(1) : 0}, ` +
      `sorts ${(sw.sorts / secs).toFixed(1)}/s, readback ${sw.readbacks ? (sw.readbackMs / sw.readbacks).toFixed(1) : 0} | ` +
      `cut rebuilds ${revealWork.rebuilds} (${revealWork.ms.toFixed(1)}, worst ${revealWork.worstMs.toFixed(1)}) | ` +
      `room pose moves ${roomPoseWork.moves} (worst ${roomPoseWork.worstJumpMm.toFixed(1)} mm) [${roomState.status}]`;
    debugLog.perf.push(line);
    if (debugLog.perf.length > MAX_TIMELINE) debugLog.perf.shift();
    debugLog.live.perf = `frame ${avg.toFixed(1)}/${p95.toFixed(1)}/${worst.toFixed(1)} ms`;
    console.info(`[perf] ${line}`);
    this.sinceSummary = 0;
    this.frames = 0;
    this.renderMs = 0;
    this.gpuMs = 0;
    this.gpuSamples = 0;
    systemTime.total = 0;
    systemTime.byName.clear();
    sw.updates = sw.updateMs = sw.sorts = sw.readbackMs = sw.readbacks = sw.drawnFrames = 0;
    revealWork.rebuilds = revealWork.ms = revealWork.worstMs = 0;
    roomPoseWork.moves = 0;
    roomPoseWork.worstJumpMm = 0;
  }
}
