/// <reference lib="webworker" />
import { decodeHyperscapeSpz, gunzip, isHyperscapeSpz, type DecodedSplats } from '../core/hyperscapeSpz.js';

/**
 * Unzips and decodes a capture's SPZ off the main thread, so the headset keeps
 * drawing frames while a 400k-splat scan is read. Replies with the decoded
 * arrays (transferred, not copied), or { hyperscape: false } for a standard
 * SPZ that Spark reads itself.
 */
export type SpzWorkerReply =
  | { ok: true; hyperscape: true; splats: DecodedSplats; ms: number }
  | { ok: true; hyperscape: false; ms: number }
  | { ok: false; error: string };

self.onmessage = async (e: MessageEvent<{ bytes: Uint8Array; maxDegree: number }>) => {
  const t0 = performance.now();
  try {
    const raw = await gunzip(e.data.bytes);
    if (!isHyperscapeSpz(raw)) {
      postMessage({ ok: true, hyperscape: false, ms: performance.now() - t0 } satisfies SpzWorkerReply);
      return;
    }
    const splats = decodeHyperscapeSpz(raw, e.data.maxDegree);
    const transfer = [splats.centers, splats.scales, splats.quats, splats.opacity, splats.rgb, ...splats.sh].map((a) => a.buffer);
    postMessage({ ok: true, hyperscape: true, splats, ms: performance.now() - t0 } satisfies SpzWorkerReply, { transfer });
  } catch (err) {
    postMessage({ ok: false, error: err instanceof Error ? err.message : String(err) } satisfies SpzWorkerReply);
  }
};
