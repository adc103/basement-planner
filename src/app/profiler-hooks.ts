import {
  DepthSensingSystem,
  InputSystem,
  SceneUnderstandingSystem,
  type Material,
  type Object3D,
  type World,
} from '@iwsdk/core';
import { debugLog } from './debug-report.js';
import { formatProfile, frameSections, profiler, slowestFrames } from './frame-profiler.js';
import { perfTest } from './perf-test.js';

/**
 * The report's profiles: back-to-back windows this long covering the last REPORT_WINDOWS of them, each
 * labelled with its clock time (as the 2 s timeline is), so whatever you did when can be matched up,
 * however long opening the menu took.
 */
const REPORT_WINDOW_MS = 5_000;
const REPORT_WINDOWS = 4;
/** Sections under this many ms per frame are folded, to keep four trees readable. */
const REPORT_MIN_MS = 0.04;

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
  let setup = -1;
  const timeSession = () => {
    const session = xr.getSession();
    if (!session || session === patched) return;
    patched = session;
    const raf = session.requestAnimationFrame.bind(session);
    let inner: XRFrameRequestCallback | null = null;
    const timed: XRFrameRequestCallback = (time, frame) => {
      profiler.frameStart();
      // Closed when IWSDK's loop starts, so the browser XR calls three makes here show inside it.
      setup = profiler.begin('three: XR frame setup (before IWSDK loop)');
      try {
        inner!(time, frame);
        if (perfTest.cpuMs > 0) {
          // The performance test's added main-thread work (see perf-test.ts).
          const token = profiler.begin('performance test: added work');
          const t = performance.now();
          while (performance.now() - t < perfTest.cpuMs);
          profiler.end(token);
        }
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

  // Before the ECS: three's XR frame setup (views, input sources) up to IWSDK's render tick, then
  // IWSDK's loop up to world.update.
  const w = world as unknown as {
    update: (delta: number, time: number) => void;
    beginRenderTick?: () => unknown;
    runXRFrameCallbacks?: (...a: unknown[]) => void;
  };
  let tickAt = -1;
  const endSetup = () => {
    profiler.end(setup);
    setup = -1;
  };
  const beginRenderTick = w.beginRenderTick;
  if (beginRenderTick)
    w.beginRenderTick = function () {
      endSetup();
      tickAt = profiler.sinceFrameStart();
      return beginRenderTick.call(this);
    };
  const update = w.update;
  w.update = function (delta: number, time: number) {
    endSetup();
    if (tickAt >= 0) profiler.add('IWSDK loop before ECS', profiler.sinceFrameStart() - tickAt);
    tickAt = -1;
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
  // three recomputes every object's world matrix each frame (scene.updateMatrixWorld, inside render),
  // timed per branch: each child of the scene and of the level root.
  timeSceneMatrices(world);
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

  // The browser's XR calls, wherever they are made (three's frame setup, input, room planes, depth, layers).
  const xrApi = globalThis as unknown as Record<string, { prototype?: object } | undefined>;
  for (const [cls, methods] of [
    ['XRFrame', ['getViewerPose', 'getPose', 'getJointPose', 'fillPoses', 'fillJointRadii', 'getDepthInformation']],
    ['XRWebGLBinding', ['getViewSubImage', 'getSubImage', 'getDepthInformation']],
  ] as const)
    for (const method of methods) timeMethod(xrApi[cls]?.prototype, method, `XR API: ${cls}.${method}`);

  // Inside the busiest IWSDK systems.
  const input = world.getSystem(InputSystem) as unknown as { input?: object } | undefined;
  timeMethod(input?.input, 'update', 'XR input (pointers, rays, hands)');
  timeMethod(input, 'updateDescendantArrays', 'interactable lists');
  // The XR part of input: sources, hand and controller poses and visuals, head, the forced matrix update
  // of everything under the XR origin, and the pointers (ray and touch intersection, events).
  timeMethod(input?.input, 'updateBrowserGamepads', 'browser gamepads');
  timeMethod((input?.input as { actions?: object } | undefined)?.actions, 'update', 'input actions');
  const xrInput = (input?.input as { xr?: Record<string, unknown> } | undefined)?.xr;
  timeMethod(xrInput, 'updateActiveInputSources', 'input sources');
  timeMethod(xrInput, 'updateControllersAndHands', 'controllers and hands (poses, visuals, gamepads)');
  timeMethod(xrInput, 'updateHandSelectFrameState', 'hand select state');
  timeMethod(xrInput, 'updatePointers', 'pointers (ray and touch hits, events)');
  timeMethod(xrInput, 'updateGazePointer', 'gaze pointer');
  const multi = xrInput?.multiPointers as Record<string, object> | undefined;
  for (const hand of ['left', 'right']) {
    timeMethod(multi?.[hand], 'computeAllIntersections', 'hit tests');
    const kinds = multi?.[hand] as Record<string, { pointer?: object }> | undefined;
    for (const kind of ['ray', 'grab', 'touch']) timeMethod(kinds?.[kind]?.pointer, 'move', `${kind} pointer`);
    timeMethod(multi?.[hand], 'processLifecycle', 'hover and press events (panel and app handlers)');
  }
  const origin = xrInput?.xrOrigin as object | undefined;
  timeMethod(origin, 'updateHead', 'head pose');
  timeMethod(origin, 'updateMatrixWorld', 'XR origin matrices (hands, rays)');
  const scene = world.getSystem(SceneUnderstandingSystem);
  timeMethod(scene, 'updatePlanes', 'planes');
  timeMethod(scene, 'updateMeshes', 'meshes');
  const depth = world.getSystem(DepthSensingSystem);
  timeMethod(depth, 'updateLocalDepth', 'read depth');
  timeMethod(depth, 'runMinMaxPreprocessing', 'depth preprocessing pass');
  timeMethod(depth, 'updateOcclusionUniforms', 'occlusion uniforms');

  void probeGpuTiming(renderer.getContext() as WebGL2RenderingContext);
  perfTest.install(world);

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
  // Stalls anywhere in the session (entering AR, the room locking in), kept past the profile's last 20 s.
  const STALL_MS = 50,
    MAX_STALLS = 12;
  const stalls: { at: number; ms: number; where: string }[] = [];
  profiler.listeners.push((slot) => {
    const ms = profiler.root.ms[slot]!;
    if (ms < STALL_MS) return;
    const where = frameSections(profiler, slot)
      .map((x) => `${x.path} ${x.ms.toFixed(1)}`)
      .join('; ');
    stalls.push({ at: Date.now(), ms, where });
    if (stalls.length > MAX_STALLS) stalls.shift();
  });
  const heap = () => (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize;

  debugLog.sections.push(() => {
    const now = performance.now();
    const clock = (t: number) => new Date(Date.now() - (now - t)).toISOString().slice(11, 19);
    const clockMs = (t: number) => new Date(Date.now() - (now - t)).toISOString().slice(11, 23);
    const lines = [
      `Frame profile (main thread, ms per frame): ${REPORT_WINDOWS} windows of ${REPORT_WINDOW_MS / 1000} s, oldest first, by clock time (UTC, as in the timeline above).`,
      `  Timers are coarse (0.1 ms): read averages, not single frames. "between callbacks" is the time the app isn't running between frames; if it stays the same while the callback grows, the frame interval grows with the callback.`,
      `  Stalls this session (frame callbacks of ${STALL_MS} ms or more; sections of 1 ms or more):`,
      ...(stalls.length
        ? stalls.map((x) => `    ${new Date(x.at).toISOString().slice(11, 23)} ${x.ms.toFixed(1)}: ${x.where}`)
        : ['    none']),
    ];
    for (let i = REPORT_WINDOWS; i >= 1; i--) {
      const from = now - i * REPORT_WINDOW_MS,
        to = now - (i - 1) * REPORT_WINDOW_MS;
      const s = profiler.summary(from, to, REPORT_MIN_MS);
      const name = `${clock(from)} to ${clock(to)}`;
      if (!s) {
        lines.push(`  ${name}: no XR frames`);
        continue;
      }
      lines.push(`  ${name}, ${s.frames} frames:`, ...formatProfile(s).map((l) => `    ${l}`));
      // A stutter is one long frame, which averages hide: what each of the longest was spent on.
      lines.push('    longest frames (start to next start = callback + gap after; sections of 1 ms or more):');
      for (const f of slowestFrames(profiler, from, to)) {
        const where = f.sections.map((x) => `${x.path} ${x.ms.toFixed(1)}`).join('; ');
        lines.push(
          `      ${clockMs(f.at)} ${f.interval.toFixed(1)} = ${f.callback.toFixed(1)} + ${f.between.toFixed(1)}${where ? `: ${where}` : ''}`,
        );
      }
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

/**
 * scene.updateMatrixWorld as three does it (an object with matrixAutoUpdate
 * recomposes its matrix, and once one changes every descendant is recomputed;
 * three recurses into every child), with each child of the scene and of the
 * level root timed as its own section, so the report names the branch that
 * costs. Outside a frame it is three's own call.
 */
function timeSceneMatrices(world: World): void {
  const scene = world.scene;
  const original = scene.updateMatrixWorld;
  // Named branches that hold other objects (panels, the plan, the rig) get their own row; single objects
  // and unnamed ones share one (each row costs a little to time).
  const labels = new WeakMap<Object3D, string>();
  const label = (o: Object3D) => {
    if (!o.name || o.children.length === 0) return 'matrices: single or unnamed objects';
    let l = labels.get(o);
    if (l === undefined) labels.set(o, (l = `matrices: ${o.name}`));
    return l;
  };
  const own = (o: Object3D, force: boolean): boolean => {
    if (o.matrixAutoUpdate) o.updateMatrix();
    if (o.matrixWorldNeedsUpdate || force) {
      if (o.matrixWorldAutoUpdate === true) {
        if (o.parent === null) o.matrixWorld.copy(o.matrix);
        else o.matrixWorld.multiplyMatrices(o.parent.matrixWorld, o.matrix);
      }
      o.matrixWorldNeedsUpdate = false;
      return true;
    }
    return force;
  };
  const children = (o: Object3D, force: boolean, split: boolean) => {
    const level = world.activeLevel.peek()?.object3D;
    for (const child of o.children) {
      const token = profiler.begin(label(child));
      if (split && child === level) children(child, own(child, force), false);
      else child.updateMatrixWorld(force);
      profiler.end(token);
    }
  };
  const token = 'scene matrices (whole scene graph)';
  scene.updateMatrixWorld = function (this: Object3D, force = false) {
    if (!profiler.active) return original.call(this, force);
    const t = profiler.begin(token);
    children(this, own(this, force), true);
    profiler.end(t);
  };
}
