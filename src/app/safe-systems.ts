import type { World } from '@iwsdk/core';
import { profiler } from './frame-profiler.js';

/**
 * three.js asks for the next XR frame only after the frame callback returns,
 * so one exception inside any system stops rendering for good: the headset
 * shows a frozen app. Wrap every registered system's update so an error is
 * logged (once per message) and the frame loop keeps running.
 */
/** Slowest system update in the current frame; DevStats keeps the overall worst. */
export const worstSystem = { ms: 0, name: '' };
/** CPU time in system updates, summed since the perf probe last read it, ms, in total and by system. */
export const systemTime = { total: 0, byName: new Map<string, number>() };

export function guardSystems(world: World, names: Map<unknown, string> = new Map()): void {
  const seen = new Set<string>();
  for (const system of world.getSystems() as unknown as Array<{ update?: (d: number, t: number) => void; constructor: { name: string } }>) {
    const update = system.update;
    if (typeof update !== 'function') continue;
    const name = names.get(system.constructor) ?? system.constructor.name;
    system.update = function guarded(delta: number, time: number) {
      const t0 = performance.now();
      const token = profiler.begin(name);
      try {
        update.call(this, delta, time);
      } catch (err) {
        const msg = `${name}: ${(err as Error)?.message ?? err}`;
        if (!seen.has(msg)) {
          seen.add(msg);
          console.error('[guard]', msg, err);
        }
      } finally {
        profiler.end(token);
      }
      const ms = performance.now() - t0;
      systemTime.total += ms;
      systemTime.byName.set(name, (systemTime.byName.get(name) ?? 0) + ms);
      if (ms > worstSystem.ms) {
        worstSystem.ms = ms;
        worstSystem.name = name;
      }
    };
  }
}
