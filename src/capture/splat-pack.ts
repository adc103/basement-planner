import type { PackedSplats } from '@sparkjsdev/spark';
import { SH_BAND_TERMS, type DecodedSplats } from '../core/hyperscapeSpz.js';
import type { SpzWorkerReply } from './spz-worker.js';

type Spark = typeof import('@sparkjsdev/spark');

/*
 * Hyperscape splats into Spark: decode on a worker, then pack into Spark's
 * format a slice at a time. No SDK imports, so the splat comparison harness
 * (scripts/splat-compare) loads exactly this code too.
 */

/**
 * Colour detail (view-dependent colour, SH) kept: Hyperscape uses all 3 degrees
 * and they visibly change the look. A frame-rate lever if needed.
 */
export const SH_DEGREE = 3;

/** Unzip and decode on a worker thread; the frame loop keeps running meanwhile. */
export function decodeInWorker(bytes: Uint8Array): Promise<Extract<SpzWorkerReply, { ok: true }>> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./spz-worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (e: MessageEvent<SpzWorkerReply>) => {
      worker.terminate();
      if (e.data.ok) resolve(e.data);
      else reject(new Error(e.data.error));
    };
    worker.onerror = (e) => {
      worker.terminate();
      reject(new Error(e.message || 'decode worker failed'));
    };
    worker.postMessage({ bytes, maxDegree: SH_DEGREE }, [bytes.buffer]);
  });
}

/** Splats packed per slice before handing the frame back, so the headset never stalls. */
const PACK_SLICE = 20000;
const nextFrame = () => new Promise<void>((r) => setTimeout(r, 0));

/**
 * Decoded Hyperscape splats into Spark's packed form (base colour, then each SH
 * band), in slices across frames.
 */
export async function toPackedSplats(lib: Spark, s: DecodedSplats): Promise<PackedSplats> {
  const encoding = { sh1Max: s.shMax[0] ?? 1, sh2Max: s.shMax[1] ?? 1, sh3Max: s.shMax[2] ?? 1 };
  const splats = new lib.PackedSplats({ maxSplats: s.count, splatEncoding: encoding });
  const arr = splats.ensureSplats(s.count);
  const { centers: c, scales: k, quats: q, opacity: a, rgb } = s;
  for (let i = 0; i < s.count; i++) {
    if (i % PACK_SLICE === PACK_SLICE - 1) await nextFrame();
    const j = i * 3;
    const r = i * 4;
    lib.utils.setPackedSplat(arr, i, c[j]!, c[j + 1]!, c[j + 2]!, k[j]!, k[j + 1]!, k[j + 2]!, q[r]!, q[r + 1]!, q[r + 2]!, q[r + 3]!, a[i]!, rgb[j]!, rgb[j + 1]!, rgb[j + 2]!);
  }
  splats.numSplats = s.count;
  const encode = [lib.utils.encodeSh1Rgb, lib.utils.encodeSh2Rgb, lib.utils.encodeSh3Rgb];
  for (let b = 0; b < s.sh.length; b++) {
    const band = s.sh[b]!;
    const width = SH_BAND_TERMS[b]! * 3;
    const out = splats.ensureSplatsSh(b + 1, s.count);
    out.fill(0);
    for (let i = 0; i < s.count; i++) {
      if (i % PACK_SLICE === PACK_SLICE - 1) await nextFrame();
      encode[b]!(out, i, band.subarray(i * width, (i + 1) * width), encoding);
    }
  }
  splats.needsUpdate = true;
  return splats;
}

