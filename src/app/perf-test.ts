import { DepthSensingSystem, type Entity, type World } from '@iwsdk/core';
import { AppState } from '../app-state-component.js';
import { perfOverride } from '../capture/splat-settings.js';
import { debugLog } from './debug-report.js';
import { profiler } from './frame-profiler.js';
import { say } from './say.js';

/**
 * A one-button experiment for what sets the frame rate when the app's own
 * code is not the limit. While you hold still, it changes one thing at a time
 * for PHASE_MS each and measures the frame interval over the steady part:
 *
 * - more main-thread work (2 ms busy each frame): the interval grows by about
 *   that much only if the main thread sets the pace;
 * - less GPU work (the scan at 50%, the scan hidden, depth occlusion off): the
 *   interval drops only if the GPU (or what it feeds) sets the pace.
 *
 * Each phase is undone after it, and the baseline is measured at both ends to
 * show drift (heat, battery). Results go in the debug report.
 */

const PHASE_MS = 5_000;
/** The start of each phase is left out: the change takes a frame or two, and the rate settles. */
const SETTLE_MS = 1_200;
/** Waits this long after Settings closes, so you can put your hands down. */
const START_DELAY_MS = 3_000;

interface Phase {
  name: string;
  apply?: (t: PerfTest) => void;
  undo?: (t: PerfTest) => void;
}

const PHASES: Phase[] = [
  { name: 'baseline' },
  { name: '+2 ms main-thread work each frame', apply: (t) => (t.cpuMs = 2), undo: (t) => (t.cpuMs = 0) },
  {
    name: 'scan at 50% resolution (less GPU)',
    apply: () => (perfOverride.resolution = 0.5),
    undo: () => (perfOverride.resolution = null),
  },
  {
    name: 'scan hidden (much less GPU)',
    apply: () => (perfOverride.hideScan = true),
    undo: () => (perfOverride.hideScan = false),
  },
  { name: 'depth occlusion off', apply: (t) => t.setDepth(false), undo: (t) => t.setDepth(null) },
  { name: 'baseline again' },
];

interface Result {
  name: string;
  frames: number;
  interval: number;
  p95: number;
  callback: number;
  between: number;
  /** Share of frames that took longer than one and a half display refreshes (missed a refresh). */
  missed: number;
}

export class PerfTest {
  /** Busy work added to each frame callback, ms (read by the profiler hooks). */
  cpuMs = 0;
  private world: World | null = null;
  private app: Entity | null = null;
  private state: 'idle' | 'waiting' | 'running' = 'idle';
  private phase = 0;
  private phaseStart = 0;
  private waitFrom = 0;
  private depthWas: boolean | null = null;
  private results: Result[] = [];
  private ranAt = '';

  install(world: World): void {
    this.world = world;
    profiler.listeners.push(() => this.tick());
    debugLog.sections.push(() => this.reportLines());
  }

  get running(): boolean {
    return this.state !== 'idle';
  }

  /** Start (from Settings): runs once Settings is closed and you have held still a moment. */
  start(app: Entity): void {
    if (this.state !== 'idle') return;
    this.app = app;
    this.state = 'waiting';
    this.waitFrom = 0;
    this.results = [];
    say(app, 'Performance test: close Settings, look at the cut, hands down, and hold still for about 35 s.');
  }

  setDepth(on: boolean | null): void {
    const depth = this.world?.getSystem(DepthSensingSystem);
    if (!depth) return;
    if (on === null) {
      if (this.depthWas !== null) depth.config.enableOcclusion.value = this.depthWas;
      this.depthWas = null;
      return;
    }
    this.depthWas ??= depth.config.enableOcclusion.peek();
    depth.config.enableOcclusion.value = on;
  }

  /** Once per XR frame, after the profiler has stored it. */
  private tick(): void {
    if (this.state === 'idle') return;
    const now = performance.now();
    if (this.state === 'waiting') {
      if (this.app?.getValue(AppState, 'settingsOpen')) {
        this.waitFrom = 0;
        return;
      }
      if (!this.waitFrom) this.waitFrom = now;
      if (now - this.waitFrom < START_DELAY_MS) return;
      this.state = 'running';
      this.phase = 0;
      this.begin(now);
      return;
    }
    if (now - this.phaseStart < PHASE_MS) return;
    this.measure(this.phaseStart + SETTLE_MS, now);
    PHASES[this.phase]!.undo?.(this);
    this.phase++;
    if (this.phase >= PHASES.length) {
      this.state = 'idle';
      this.ranAt = new Date().toISOString().slice(11, 19);
      say(this.app, 'Performance test done. Open the menu and copy the debug report.', 'done');
      return;
    }
    this.begin(now);
  }

  private begin(now: number): void {
    const phase = PHASES[this.phase]!;
    phase.apply?.(this);
    this.phaseStart = now;
    say(this.app, `Performance test ${this.phase + 1}/${PHASES.length}: ${phase.name}. Hold still.`);
  }

  private measure(from: number, to: number): void {
    const s = profiler.summary(from, to);
    if (!s) return;
    const slots = profiler.slots(from, to);
    // One and a half refreshes at the rate asked for while the scan shows (90 Hz).
    const late = slots.filter((slot) => profiler.interval[slot]! > 1.5 * (1000 / 90)).length;
    const callback = s.rows.find((r) => r.depth === 0)?.avg ?? 0;
    this.results.push({
      name: PHASES[this.phase]!.name,
      frames: s.frames,
      interval: s.interval.avg,
      p95: s.interval.p95,
      callback,
      between: s.between.avg,
      missed: slots.length ? late / slots.length : 0,
    });
  }

  private reportLines(): string[] {
    if (this.state !== 'idle')
      return [`Performance test: running (${this.state}, phase ${this.phase + 1} of ${PHASES.length})`];
    if (!this.results.length) return [];
    const base = this.results[0]!.interval;
    return [
      `Performance test (${this.ranAt} UTC; ${PHASE_MS / 1000} s a phase, the first ${SETTLE_MS / 1000} s of each left out; ms):`,
      `  ${'phase'.padEnd(36)} interval   p95  missed  callback  between  vs baseline`,
      ...this.results.map(
        (r) =>
          `  ${r.name.padEnd(36).slice(0, 36)} ${r.interval.toFixed(2).padStart(8)} ${r.p95.toFixed(1).padStart(5)} ${`${Math.round(r.missed * 100)}%`.padStart(7)} ${r.callback.toFixed(2).padStart(9)} ${r.between.toFixed(2).padStart(8)} ${`${r.interval - base >= 0 ? '+' : '-'}${Math.abs(r.interval - base).toFixed(2)}`.padStart(8)}`,
      ),
      `  Reading it: if +2 ms of work raised the interval by about 2, the main thread sets the pace; if less GPU work lowered it, the GPU does.`,
    ];
  }
}

export const perfTest = new PerfTest();
