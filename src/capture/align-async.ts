import { globalAlign, type FitResult, type Pose2, type RoomFeatures } from '../core/scanFit.js';

let worker: Worker | null | undefined;
let nextId = 1;
const waiting = new Map<number, (r: { result: FitResult | null; ms: number }) => void>();

function getWorker(): Worker | null {
  if (worker !== undefined) return worker;
  try {
    worker = new Worker(new URL('./align.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (e: MessageEvent<{ id: number; result?: FitResult | null; error?: string; ms: number }>) => {
      const done = waiting.get(e.data.id);
      waiting.delete(e.data.id);
      if (e.data.error) console.warn('[align] search failed', e.data.error);
      done?.({ result: e.data.result ?? null, ms: e.data.ms });
    };
  } catch (err) {
    console.warn('[align] no worker; searching on the main thread', err);
    worker = null;
  }
  return worker;
}

/** globalAlign off the main thread (on it if workers aren't available); also how long it took, ms. */
export function globalAlignAsync(
  source: Float32Array,
  targets: Float32Array,
  opts: { sourceYaw: number; near?: Pose2; features?: RoomFeatures },
): Promise<{ result: FitResult | null; ms: number }> {
  const w = getWorker();
  if (!w) {
    const t0 = performance.now();
    return Promise.resolve({ result: globalAlign(source, targets, opts), ms: performance.now() - t0 });
  }
  const id = nextId++;
  return new Promise((resolve) => {
    waiting.set(id, resolve);
    w.postMessage({ id, source, targets, opts });
  });
}
