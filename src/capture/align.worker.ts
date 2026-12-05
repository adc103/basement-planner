/// <reference lib="webworker" />
import { globalAlign, type Pose2, type RoomFeatures } from '../core/scanFit.js';

/** Runs the whole-room scan search off the main thread (it takes long enough to drop frames). */
self.onmessage = (e: MessageEvent<{ id: number; source: Float32Array; targets: Float32Array; opts: { sourceYaw: number; near?: Pose2; features?: RoomFeatures } }>) => {
  const { id, source, targets, opts } = e.data;
  const t0 = performance.now();
  try {
    const result = globalAlign(source, targets, opts);
    (self as unknown as Worker).postMessage({ id, result, ms: performance.now() - t0 });
  } catch (err) {
    (self as unknown as Worker).postMessage({ id, error: String(err), ms: performance.now() - t0 });
  }
};
