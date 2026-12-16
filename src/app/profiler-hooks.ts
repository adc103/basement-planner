import {
  DepthSensingSystem,
  InputSystem,
  SceneUnderstandingSystem,
  type Material,
  type Object3D,
  type World,
} from '@iwsdk/core';
import { debugLog } from './debug-report.js';
import { formatProfile, profiler } from './frame-profiler.js';

/**
 * The report's profiles: two back-to-back windows this long, the later one ending REPORT_SKIP_MS before
 * the report (so opening the menu isn't in them). Hold one way for the first, another for the second.
 */
const REPORT_WINDOW_MS = 5_000;
const REPORT_SKIP_MS = 2_000;

/** Wrap obj[method] so each call is a profiler section. Missing methods are left alone. */
export function timeMethod(obj: object | undefined | null, method: string, label: string): void {
  const target = obj as Record<string, unknown> | null | undefined;
  const fn = target?.[method];
  if (!target || typeof fn !== 'function') return;
  target[method] = function (this: unknown, ...args: unknown[]) {
    const token = profiler.begin(label);
    try {
      return (fn as (...a: unknown[]) => unknown).apply(this, args);
    } finally {
      profiler.end(token);
    }
  };
}

/**
 * Feed the frame profiler (see frame-profiler.ts): the XR frame callback is the
 * root; under it the ECS update (each system, through guardSystems, and the
 * busiest IWSDK systems' own steps), the XR frame callbacks, and the render
 * (before-render hooks, each draw call by object, after-render hooks). What is
 * left in the callback is three's XR frame setup and IWSDK's loop. Call after
 * every system is registered (their init() chains scene hooks this wraps).
 */
export function installProfiler(world: World): void {
  const renderer = world.renderer;
  const xr = renderer.xr;

  // The frame: three asks the session for the next frame from inside each one, so wrapping
  // the session's requestAnimationFrame times the whole callback.
  let patched: XRSession | null = null;
  const timeSession = () => {
    const session = xr.getSession();
    if (!session || session === patched) return;
    patched = session;
    const raf = session.requestAnimationFrame.bind(session);
    let inner: XRFrameRequestCallback | null = null;
    const timed: XRFrameRequestCallback = (time, frame) => {
      profiler.frameStart();
      try {
        inner!(time, frame);
      } finally {
        profiler.frameEnd();
      }
    };
    session.requestAnimationFrame = (callback: XRFrameRequestCallback) => {
      inner = callback;
      return raf(timed);
    };
  };
  xr.addEventListener('sessionstart', timeSession);
  timeSession();

  // Before the ECS: three's XR frame setup (input sources, views) and IWSDK's loop up to world.update.
  const w = world as unknown as {
    update: (delta: number, time: number) => void;
    runXRFrameCallbacks?: (...a: unknown[]) => void;
  };
  const update = w.update;
  w.update = function (delta: number, time: number) {
    profiler.add('before ecs (three XR frame setup, IWSDK loop)', profiler.sinceFrameStart());
    const token = profiler.begin('ecs');
    try {
      update.call(this, delta, time);
    } finally {
      profiler.end(token);
    }
  };
  timeMethod(w, 'runXRFrameCallbacks', 'xr frame callbacks');

  // Render, and each draw call by what drew it.
  timeMethod(renderer, 'render', 'render');
  timeMethod(xr, 'updateCamera', 'xr camera update');
  const labels = new WeakMap<object, string>();
  const drawLabel = (object: Object3D, material: Material): string => {
    let label = labels.get(object);
    if (label === undefined) {
      let named: Object3D | null = object;
      while (named && !named.name) named = named.parent;
      const where = !named ? object.type : named === object ? named.name : `${named.name} > ${object.type}`;
      label = `draw: ${where} [${material.type}]`;
      labels.set(object, label);
    }
    return label;
  };
  const direct = renderer.renderBufferDirect;
  renderer.renderBufferDirect = function (this: unknown, ...args: Parameters<typeof direct>) {
    const token = profiler.active ? profiler.begin(drawLabel(args[4] as Object3D, args[3] as Material)) : -1;
    try {
      return direct.apply(this, args);
    } finally {
      profiler.end(token);
    }
  } as typeof direct;
  timeMethod(world.scene, 'onBeforeRender', 'before-render hooks');
  timeMethod(world.scene, 'onAfterRender', 'after-render hooks');

  // Inside the busiest IWSDK systems.
  const input = world.getSystem(InputSystem) as unknown as { input?: object } | undefined;
  timeMethod(input?.input, 'update', 'XR input (pointers, rays, hands)');
  timeMethod(input, 'updateDescendantArrays', 'interactable lists');
  const scene = world.getSystem(SceneUnderstandingSystem);
  timeMethod(scene, 'updatePlanes', 'planes');
  timeMethod(scene, 'updateMeshes', 'meshes');
  const depth = world.getSystem(DepthSensingSystem);
  timeMethod(depth, 'updateLocalDepth', 'read depth');
  timeMethod(depth, 'runMinMaxPreprocessing', 'depth preprocessing pass');
  timeMethod(depth, 'updateOcclusionUniforms', 'occlusion uniforms');

  void probeGpuTiming(renderer.getContext() as WebGL2RenderingContext);

  // Work outside frames: long tasks (50 ms and up) and the JS heap.
  const outside = { longTasks: 0, longTaskMs: 0 };
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        outside.longTasks++;
        outside.longTaskMs += e.duration;
      }
    }).observe({ type: 'longtask', buffered: false });
  } catch {
    /* not supported */
  }
  let longTasksAtReport = 0,
    longMsAtReport = 0;
  const heap = () => (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize;

  debugLog.sections.push(() => {
    const now = performance.now();
    const end = now - REPORT_SKIP_MS;
    const lines = [
      `Frame profile (main thread, ms per frame): two ${REPORT_WINDOW_MS / 1000} s windows, the second ending ${REPORT_SKIP_MS / 1000} s before this report (opening the menu is left out).`,
      `  Timers are coarse (0.1 ms): read averages, not single frames. "between callbacks" near 0 means the main thread sets the pace; large means it waits (GPU, compositor, display).`,
    ];
    const windows: [string, number, number][] = [
      [
        `A: ${(REPORT_SKIP_MS + 2 * REPORT_WINDOW_MS) / 1000} to ${(REPORT_SKIP_MS + REPORT_WINDOW_MS) / 1000} s before the report`,
        end - 2 * REPORT_WINDOW_MS,
        end - REPORT_WINDOW_MS,
      ],
      [
        `B: ${(REPORT_SKIP_MS + REPORT_WINDOW_MS) / 1000} to ${REPORT_SKIP_MS / 1000} s before the report`,
        end - REPORT_WINDOW_MS,
        end,
      ],
    ];
    for (const [name, from, to] of windows) {
      const s = profiler.summary(from, to);
      if (!s) {
        lines.push(`  ${name}: no XR frames`);
        continue;
      }
      lines.push(`  ${name}, ${s.frames} frames:`, ...formatProfile(s).map((l) => `    ${l}`));
    }
    const h = heap();
    lines.push(
      `  Outside frames: ${outside.longTasks - longTasksAtReport} long tasks (${Math.round(outside.longTaskMs - longMsAtReport)} ms) since the last report${h ? `; JS heap ${(h / 1048576).toFixed(0)} MB` : ''}`,
    );
    longTasksAtReport = outside.longTasks;
    longMsAtReport = outside.longTaskMs;
    return lines;
  });
}

/**
 * Every way this browser could time GPU work, for the report: WebGL's timer
 * queries (what the app's own renderer would need), and WebGPU with its
 * timestamp-query feature and WebXR binding (which only time WebGPU work).
 */
async function probeGpuTiming(gl: WebGL2RenderingContext): Promise<void> {
  const parts: string[] = [];
  const webgl = ['EXT_disjoint_timer_query_webgl2', 'EXT_disjoint_timer_query'].filter((name) =>
    gl.getSupportedExtensions()?.includes(name),
  );
  parts.push(`WebGL timer queries: ${webgl.length ? webgl.join(', ') : 'none'}`);
  const gpu = (
    navigator as Navigator & {
      gpu?: {
        requestAdapter(): Promise<{ features: Set<string>; info?: { vendor?: string; architecture?: string } } | null>;
      };
    }
  ).gpu;
  if (!gpu) parts.push('WebGPU: not available');
  else {
    try {
      const adapter = await gpu.requestAdapter();
      if (!adapter) parts.push('WebGPU: no adapter');
      else
        parts.push(
          `WebGPU: yes (${[adapter.info?.vendor, adapter.info?.architecture].filter(Boolean).join(' ') || 'adapter'}), timestamp-query ${adapter.features.has('timestamp-query') ? 'yes' : 'no'}`,
        );
    } catch (err) {
      parts.push(`WebGPU: adapter request failed (${(err as Error)?.message ?? err})`);
    }
  }
  parts.push(`WebXR WebGPU binding: ${'XRGPUBinding' in globalThis ? 'yes' : 'no'}`);
  debugLog.live.gpuTiming = parts.join('; ');
}
