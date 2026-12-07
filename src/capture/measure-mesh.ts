import type { MeshPart, Up } from '../core/capture.js';
import type { ComputeReply, ComputeRequest, MeshResult } from './measure-mesh-messages.js';

/**
 * Runs heavy one-off work in measure-mesh.worker.ts so the app keeps drawing (a
 * long task on the main thread freezes the headset's view). One worker,
 * started on first use; requests are answered in order.
 */
let worker: Worker | null = null;
let nextId = 0;
const waiting = new Map<number, { resolve: (r: unknown) => void; reject: (e: Error) => void }>();

/** Request fields without the id, which run() adds. */
type Job = Omit<ComputeRequest, 'id'>;

function run<T>(job: Job, transfer: Transferable[] = []): Promise<T> {
  if (!worker) {
    worker = new Worker(new URL('./measure-mesh.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (e: MessageEvent<ComputeReply>) => {
      const r = e.data;
      const w = waiting.get(r.id);
      waiting.delete(r.id);
      if (!w) return;
      if (r.ok) w.resolve(r.result);
      else w.reject(new Error(r.error));
    };
    worker.onerror = (e) => {
      // The worker itself failed: everything waiting fails, and the next request starts a new one.
      for (const w of waiting.values()) w.reject(new Error(e.message || 'mesh worker failed'));
      waiting.clear();
      worker?.terminate();
      worker = null;
    };
  }
  const id = ++nextId;
  return new Promise<T>((resolve, reject) => {
    waiting.set(id, { resolve: resolve as (r: unknown) => void, reject });
    worker!.postMessage({ ...job, id } as ComputeRequest, transfer);
  });
}

/** The capture's room mesh, measured: flattened, turned up (found if not given), analysed, wall faces. The parts' arrays are handed over. */
export function measureMesh(parts: MeshPart[], up: Up | null, cameras: Float32Array | null): Promise<MeshResult> {
  return run<MeshResult>({ op: 'mesh', parts, up, cameras }, parts.flatMap((p) => (p.index ? [p.positions.buffer, p.index.buffer] : [p.positions.buffer])));
}
