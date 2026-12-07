/// <reference lib="webworker" />
import { decodeHyperscapeSpz, gunzip, isHyperscapeSpz, type DecodedSplats } from '../core/hyperscapeSpz.js';
import type { CutWorkerReply, CutWorkerRequest } from './cut-splat-messages.js';
import { buildCutData, FLOATS_PER_SPLAT } from '../core/cutSplatData.js';
import { applyPruneMask, pruneMask } from '../core/cutPrune.js';
import { pruneKey, readPruneMask, writePruneMask } from './prune-cache.js';

/** Holds one capture's decoded splats and builds cut-out data from them on request (see cutSplatData), off the main thread. */
let splats: DecodedSplats | null = null;
let captureKey = '';

self.onmessage = async (e: MessageEvent<CutWorkerRequest>) => {
  const msg = e.data;
  if (msg.type === 'load') {
    const t0 = performance.now();
    try {
      const raw = await gunzip(msg.bytes);
      if (!isHyperscapeSpz(raw)) throw new Error('not a Hyperscape SPZ');
      splats = decodeHyperscapeSpz(raw, msg.maxDegree);
      captureKey = `${msg.key}|${msg.maxDegree}`;
      postMessage({ type: 'loaded', ok: true, count: splats.count, ms: performance.now() - t0 } satisfies CutWorkerReply);
    } catch (err) {
      postMessage({ type: 'loaded', ok: false, error: err instanceof Error ? err.message : String(err) } satisfies CutWorkerReply);
    }
    return;
  }
  if (msg.type === 'build' && splats) {
    const t0 = performance.now();
    const data = buildCutData(splats, msg.toPlan, msg.windows, msg.region);
    const n = data.length / FLOATS_PER_SPLAT;
    const key = msg.prune ? pruneKey(captureKey, msg.toPlan, msg.windows, msg.region) : '';
    // Pruned before (same capture, placement, cuts and side): show the pruned set straight away.
    const saved = msg.prune ? await readPruneMask(key, n) : null;
    if (saved) {
      const pruned = applyPruneMask(data, saved);
      postMessage({ type: 'built', id: msg.id, data: pruned, count: pruned.length / FLOATS_PER_SPLAT, ms: performance.now() - t0, prunedFrom: n } satisfies CutWorkerReply, [pruned.buffer]);
      return;
    }
    // The full set first, to show at once; then the pruned one to swap in.
    const full = msg.prune ? data.slice() : data;
    postMessage({ type: 'built', id: msg.id, data: full, count: n, ms: performance.now() - t0 } satisfies CutWorkerReply, [full.buffer]);
    if (!msg.prune) return;
    const t1 = performance.now();
    const { keep, eyes } = pruneMask(data, msg.toPlan, msg.windows, msg.region);
    const pruned = keep ? applyPruneMask(data, keep) : data;
    if (keep) void writePruneMask(key, n, keep);
    postMessage({ type: 'pruned', id: msg.id, data: pruned, count: pruned.length / FLOATS_PER_SPLAT, ms: performance.now() - t1, eyes } satisfies CutWorkerReply, [pruned.buffer]);
  }
};

