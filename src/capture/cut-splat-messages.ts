import type { VisRegion, VisWindow } from '../core/splatVisibility.js';

/** Messages to and from the cut-splat worker (kept apart from the worker itself, which installs a message handler). */
export type CutWorkerRequest =
  | { type: 'load'; bytes: Uint8Array; maxDegree: number }
  | { type: 'build'; id: number; toPlan: number[]; windows: VisWindow[]; region: VisRegion };

export type CutWorkerReply =
  | { type: 'loaded'; ok: true; count: number; ms: number }
  | { type: 'loaded'; ok: false; error: string }
  | { type: 'built'; id: number; data: Float32Array; count: number; ms: number };
