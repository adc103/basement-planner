import type { MeshAnalysis, MeshPart, Up } from '../core/capture.js';

/** Work for measure-mesh.worker.ts. */
export type ComputeRequest = { id: number; op: 'mesh'; parts: MeshPart[]; up: Up | null; cameras: Float32Array | null };

export interface MeshResult {
  triangles: number;
  up: Up;
  analysis: MeshAnalysis;
  walls: Float32Array;
  /** Time the worker spent, ms (the main thread's freeze this used to be). */
  ms: number;
}

export type ComputeReply = { id: number; ok: true; result: MeshResult } | { id: number; ok: false; error: string };
