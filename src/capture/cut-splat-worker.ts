/// <reference lib="webworker" />
import { decodeHyperscapeSpz, gunzip, isHyperscapeSpz, type DecodedSplats } from '../core/hyperscapeSpz.js';
import type { CutWorkerReply, CutWorkerRequest } from './cut-splat-messages.js';
import { buildCutData, FLOATS_PER_SPLAT } from '../core/cutSplatData.js';

/** Holds one capture's decoded splats and builds cut-out data from them on request (see cutSplatData), off the main thread. */
let splats: DecodedSplats | null = null;

self.onmessage = async (e: MessageEvent<CutWorkerRequest>) => {
  const msg = e.data;
  if (msg.type === 'load') {
    const t0 = performance.now();
    try {
      const raw = await gunzip(msg.bytes);
      if (!isHyperscapeSpz(raw)) throw new Error('not a Hyperscape SPZ');
      splats = decodeHyperscapeSpz(raw, msg.maxDegree);
      postMessage({ type: 'loaded', ok: true, count: splats.count, ms: performance.now() - t0 } satisfies CutWorkerReply);
    } catch (err) {
      postMessage({ type: 'loaded', ok: false, error: err instanceof Error ? err.message : String(err) } satisfies CutWorkerReply);
    }
    return;
  }
  if (msg.type === 'build' && splats) {
    const t0 = performance.now();
    const data = buildCutData(splats, msg.toPlan, msg.windows, msg.region);
    postMessage({ type: 'built', id: msg.id, data, count: data.length / FLOATS_PER_SPLAT, ms: performance.now() - t0 } satisfies CutWorkerReply, [data.buffer]);
  }
};

