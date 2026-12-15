/// <reference lib="webworker" />
import { decodeHyperscapeSpz, gunzip, isHyperscapeSpz, type DecodedSplats } from '../core/hyperscapeSpz.js';
import type { CutWorkerReply, CutWorkerRequest } from './cut-splat-messages.js';
import { buildCutData, buildHiddenData, FLOATS_PER_SPLAT, HIDDEN_SH_DEGREE, packSplats } from '../core/cutSplatData.js';
import { applyPruneMask, Pruner } from '../core/cutPrune.js';
import { pruneKey, readPruneMask, writePruneMask } from './prune-cache.js';

/**
 * Holds one capture's decoded splats and builds cut-out sets from them on
 * request (see cutSplatData), off the main thread.
 *
 * Builds come first: a set is answered at once, in full (or already pruned,
 * when a saved pruning fits). Pruning (cutPrune, seconds on a Quest) runs
 * afterwards one eye at a time, yielding between eyes, so the set for the
 * side you're walking towards never waits behind it. Pruning for a placement
 * or cuts that have since changed is dropped.
 */
let splats: DecodedSplats | null = null;
let captureKey = '';
let deferredSH:Uint8Array|null=null;
let cutDegree=0;
/** Send sets packed (32 bytes a splat), so the main thread only copies them to the GPU. */
let packed = false;
const out = (data: Float32Array) => (packed ? packSplats(data) : data);

interface PruneJob {
  id: number;
  base: string;
  key: string;
  data: Float32Array;
  pruner: Pruner;
  t0: number;
  ms: number;
}
const pruneQueue: PruneJob[] = [];
let pumping = false;

self.onmessage = async (e: MessageEvent<CutWorkerRequest>) => {
  const msg = e.data;
  if (msg.type === 'load') {
    const t0 = performance.now();
    pruneQueue.length = 0;
    deferredSH=null; splats=null;
    try {
      const raw = await gunzip(msg.bytes);
      if (!isHyperscapeSpz(raw)) throw new Error('not a Hyperscape SPZ');
      cutDegree=msg.maxDegree;
      packed = msg.packed;
      splats = decodeHyperscapeSpz(raw, HIDDEN_SH_DEGREE);
      // Hidden portals need only DC. Decode view-dependent bands lazily if a cut needs them.
      deferredSH=cutDegree>0?raw:null;
      captureKey = `${msg.key}|${msg.maxDegree}`;
      postMessage({ type: 'loaded', ok: true, count: splats.count, ms: performance.now() - t0 } satisfies CutWorkerReply);
    } catch (err) {
      postMessage({ type: 'loaded', ok: false, error: err instanceof Error ? err.message : String(err) } satisfies CutWorkerReply);
    }
    return;
  }
  if(msg.type==='build-hidden'&&splats){const data=out(buildHiddenData(splats,msg.toPlan,msg.regions));postMessage({type:'hidden-built',id:msg.id,data} satisfies CutWorkerReply,[data.buffer]);return;}
  if (msg.type === 'build' && splats) {
    // Sets for another placement or other cuts won't be shown: don't spend time pruning them.
    for (let i = pruneQueue.length - 1; i >= 0; i--) if (pruneQueue[i]!.base !== msg.base) pruneQueue.splice(i, 1);
    const t0 = performance.now();
    if(deferredSH){splats=decodeHyperscapeSpz(deferredSH,cutDegree);deferredSH=null;}
    const data = buildCutData(splats, msg.toPlan, msg.windows, msg.region);
    const n = data.length / FLOATS_PER_SPLAT;
    const key = msg.prune ? pruneKey(captureKey, msg.toPlan, msg.windows, msg.region) : '';
    // Pruned before (same capture, placement, cuts and side): show the pruned set straight away.
    const saved = msg.prune ? await readPruneMask(key, n) : null;
    if (saved) {
      const pruned = applyPruneMask(data, saved);
      const sent = out(pruned);
      postMessage({ type: 'built', id: msg.id, data: sent, count: pruned.length / FLOATS_PER_SPLAT, ms: performance.now() - t0, prunedFrom: n } satisfies CutWorkerReply, [sent.buffer]);
      return;
    }
    // The full set first, to show at once; the pruned one swaps in later.
    // Packing makes a new array, so the floats stay here for pruning without a copy.
    const full = packed ? packSplats(data) : msg.prune ? data.slice() : data;
    postMessage({ type: 'built', id: msg.id, data: full, count: n, ms: performance.now() - t0 } satisfies CutWorkerReply, [full.buffer]);
    if (!msg.prune) return;
    pruneQueue.push({ id: msg.id, base: msg.base, key, data, pruner: new Pruner(data, msg.toPlan, msg.windows, msg.region), t0: performance.now(), ms: 0 });
    void pump();
  }
};

/** Works through the pruning queue one eye at a time, letting builds in between. */
async function pump(): Promise<void> {
  if (pumping) return;
  pumping = true;
  try {
    while (pruneQueue.length) {
      const job = pruneQueue[0]!;
      const t = performance.now();
      const done = job.pruner.step();
      job.ms += performance.now() - t;
      if (done) {
        pruneQueue.shift();
        const { keep, eyes } = job.pruner.result();
        const pruned = keep ? applyPruneMask(job.data, keep) : job.data;
        if (keep) void writePruneMask(job.key, job.data.length / FLOATS_PER_SPLAT, keep);
        const sent = out(pruned);
        postMessage({ type: 'pruned', id: job.id, data: sent, count: pruned.length / FLOATS_PER_SPLAT, ms: job.ms, eyes } satisfies CutWorkerReply, [sent.buffer]);
      }
      // Let a waiting build (or anything else) in.
      await new Promise((r) => setTimeout(r, 0));
    }
  } finally {
    pumping = false;
  }
}
