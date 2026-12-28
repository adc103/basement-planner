/// <reference lib="webworker" />
import { decodeHyperscapeSpz, gunzip, isHyperscapeSpz, type DecodedSplats } from '../core/hyperscapeSpz.js';
import type { CutWorkerReply, CutWorkerRequest } from './cut-splat-messages.js';
import { buildCutData, FLOATS_PER_SPLAT, HIDDEN_SH_DEGREE, packSplats } from '../core/cutSplatData.js';
import { drawOrder, HideBuilder } from '../core/hide-fill.js';
import { applyPruneMask, Pruner } from '../core/cutPrune.js';
import { HidePruner } from '../core/hidePrune.js';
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
let hides: HideBuilder | null = null;
let hiddenWanted = 0;
let hiddenCenters: { id: number; under: Float32Array; over: Float32Array } | null = null;
let hiddenEye: [number, number, number] | null = null;
let hiddenPrune: { id: number; key: string; under: Float32Array; over: Float32Array; pruner: HidePruner; ms: number } | null = null;
/** Splats in the order to draw them from the last eye asked for, so the smaller set can take over mid-look. */
function inOrder(data: Float32Array): Float32Array {
  if (!hiddenEye) return data;
  const order = drawOrder(centersOf(data), ...hiddenEye), sorted = new Float32Array(data.length);
  order.forEach((from, to) => sorted.set(data.subarray(from * FLOATS_PER_SPLAT, (from + 1) * FLOATS_PER_SPLAT), to * FLOATS_PER_SPLAT));
  return sorted;
}
function sendPruned(id: number, under: Float32Array, over: Float32Array, keep: Uint8Array, ms: number, eyes: number): void {
  const first = under.length / FLOATS_PER_SPLAT, n = first + over.length / FLOATS_PER_SPLAT, both = new Float32Array(under.length + over.length);
  both.set(under);
  both.set(over, under.length);
  let kept = 0;
  for (let i = 0; i < first; i++) if (keep[i >> 3]! & (1 << (i & 7))) kept++;
  if (!n) return;
  const all = applyPruneMask(both, keep), a = inOrder(all.slice(0, kept * FLOATS_PER_SPLAT)), b = inOrder(all.slice(kept * FLOATS_PER_SPLAT));
  hiddenCenters = { id, under: centersOf(a), over: centersOf(b) };
  const u = out(a), o = out(b);
  postMessage({ type: 'hidden-pruned', id, under: u, over: o, ms, eyes } satisfies CutWorkerReply, [u.buffer, o.buffer]);
}
/** View-dependent colour is decoded the first time something needs it. */
function fullColour(): void {
  if (deferredSH) {
    splats = decodeHyperscapeSpz(deferredSH, cutDegree);
    deferredSH = null;
  }
}
const centersOf = (data: Float32Array) => {
  const n = data.length / FLOATS_PER_SPLAT, c = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) for (let a = 0; a < 3; a++) c[i * 3 + a] = data[i * FLOATS_PER_SPLAT + a]!;
  return c;
};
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
    deferredSH=null; splats=null; hides=null; hiddenCenters=null; hiddenWanted=0; hiddenPrune=null; hiddenEye=null;
    try {
      const raw = await gunzip(msg.bytes);
      if (!isHyperscapeSpz(raw)) throw new Error('not a Hyperscape SPZ');
      cutDegree=msg.maxDegree;
      packed = msg.packed;
      splats = decodeHyperscapeSpz(raw, HIDDEN_SH_DEGREE);
      deferredSH=cutDegree>0?raw:null;
      captureKey = `${msg.key}|${msg.maxDegree}`;
      postMessage({ type: 'loaded', ok: true, count: splats.count, ms: performance.now() - t0 } satisfies CutWorkerReply);
    } catch (err) {
      postMessage({ type: 'loaded', ok: false, error: err instanceof Error ? err.message : String(err) } satisfies CutWorkerReply);
    }
    return;
  }
  if (msg.type === 'sort-hidden') {
    hiddenEye = msg.eye;
    if (hiddenCenters?.id !== msg.id) return;
    const under = drawOrder(hiddenCenters.under, ...msg.eye), over = drawOrder(hiddenCenters.over, ...msg.eye);
    postMessage({ type: 'hidden-sorted', id: msg.id, under, over } satisfies CutWorkerReply, [under.buffer, over.buffer]);
    return;
  }
  if (msg.type === 'build-hidden' && splats) {
    hiddenWanted = msg.id;
    hiddenPrune = null;
    const t0 = performance.now();
    try {
      fullColour();
      hides ??= new HideBuilder(splats);
      const made = await hides.build(msg.toPlan, msg.targets, () => hiddenWanted !== msg.id, () => new Promise((r) => setTimeout(r, 0)));
      if (!made) return;
      const count = (made.under.length + made.over.length) / FLOATS_PER_SPLAT;
      const key = msg.prune ? pruneKey(captureKey + '|hidden', msg.toPlan, msg.targets as never, null as never) : '';
      const saved = msg.prune ? await readPruneMask(key, count) : null;
      if (hiddenWanted !== msg.id) return;
      hiddenCenters = { id: msg.id, under: centersOf(made.under), over: centersOf(made.over) };
      const under = out(made.under), over = out(made.over);
      // The fills stay here for next time, so they are copied over rather than handed over.
      postMessage({ type: 'hidden-built', id: msg.id, under, over, fills: made.fills, ms: performance.now() - t0 } satisfies CutWorkerReply, [under.buffer, over.buffer]);
      if (saved) sendPruned(msg.id, made.under, made.over, saved, 0, 0);
      else if (msg.prune) {
        hiddenPrune = { id: msg.id, key, under: made.under, over: made.over, pruner: new HidePruner(made.under, made.over, msg.toPlan, msg.targets, made.fills), ms: 0 };
        void pump();
      }
    } catch (err) {
      postMessage({ type: 'hidden-failed', id: msg.id, error: err instanceof Error ? err.message : String(err) } satisfies CutWorkerReply);
    }
    return;
  }
  if (msg.type === 'build' && splats) {
    // Sets for another placement or other cuts won't be shown: don't spend time pruning them.
    for (let i = pruneQueue.length - 1; i >= 0; i--) if (pruneQueue[i]!.base !== msg.base) pruneQueue.splice(i, 1);
    const t0 = performance.now();
    fullColour();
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
    while (pruneQueue.length || hiddenPrune) {
      if (hiddenPrune) {
        const job = hiddenPrune, t = performance.now(), done = job.pruner.step();
        job.ms += performance.now() - t;
        if (done) {
          hiddenPrune = null;
          const keep = job.pruner.result();
          if (keep) {
            void writePruneMask(job.key, (job.under.length + job.over.length) / FLOATS_PER_SPLAT, keep);
            sendPruned(job.id, job.under, job.over, keep, job.ms, job.pruner.steps);
          }
        }
        await new Promise((r) => setTimeout(r, 0));
        continue;
      }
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
