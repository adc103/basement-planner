import { visibleSplats, type VisRegion, type VisWindow } from '../core/splatVisibility.js';

/** Finds the splats the see-through cuts can show, off the main thread (a few hundred thousand splats take a while). */
export interface VisRequest {
  id: number;
  centers: Float32Array;
  toPlan: number[];
  windows: VisWindow[];
  region: VisRegion;
  /** Peak opacity per splat: those too faint to ever be drawn are left out. */
  opacity?: Float32Array;
}
export interface VisReply {
  id: number;
  indices: Uint32Array;
  ms: number;
}

self.onmessage = (e: MessageEvent<VisRequest>) => {
  const t0 = performance.now();
  const { id, centers, toPlan, windows, region, opacity } = e.data;
  const indices = visibleSplats(centers, toPlan, windows, region, opacity);
  const reply: VisReply = { id, indices, ms: performance.now() - t0 };
  (self as unknown as Worker).postMessage(reply, [indices.buffer]);
};
