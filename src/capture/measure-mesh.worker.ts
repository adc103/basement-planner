/// <reference lib="webworker" />
import { analyzeMesh, detectUp, flattenTriangles, rotatePositions, upRotation, wallFaces } from '../core/capture.js';
import type { ComputeReply, ComputeRequest } from './measure-mesh-messages.js';

/**
 * Heavy one-off work off the main thread, so the app keeps drawing: the
 * capture's room mesh (flatten, find up, measure, wall faces). See measure-mesh.ts.
 * (Room fits have their own worker: capture/align-async.)
 */
self.onmessage = (e: MessageEvent<ComputeRequest>) => {
  const msg = e.data;
  try {
    if (msg.op === 'mesh') {
      const t0 = performance.now();
      const positions = flattenTriangles(msg.parts);
      const up = msg.up ?? detectUp(positions, msg.cameras);
      const p = rotatePositions(positions, upRotation(up));
      const analysis = analyzeMesh(p);
      const walls = wallFaces(p, analysis.floorY, analysis.ceilingY);
      const reply: ComputeReply = { id: msg.id, ok: true, result: { triangles: positions.length / 9, up, analysis, walls, ms: performance.now() - t0 } };
      postMessage(reply, [analysis.wallSlice.buffer, walls.buffer, ...(analysis.upperSlice ? [analysis.upperSlice.buffer] : []), ...analysis.rows.map((r) => r.points.buffer)]);
    }
  } catch (err) {
    postMessage({ id: msg.id, ok: false, error: err instanceof Error ? err.message : String(err) } satisfies ComputeReply);
  }
};
