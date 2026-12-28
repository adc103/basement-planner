import type { HideFill, HideTarget } from '../core/hide-fill.js';
import type { VisRegion, VisWindow } from '../core/splatVisibility.js';

/** A set's data: floats as cutSplatData builds them, or packed (Uint32Array) when the load asked for it. */
export type SetData = Float32Array | Uint32Array;

/** Messages to and from the cut-splat worker (kept apart from the worker itself, which installs a message handler). */
export type CutWorkerRequest =
  | { type: 'load'; key: string; bytes: Uint8Array; maxDegree: number; /** Send sets packed (cutSplatData's packSplats). */ packed: boolean }
  | { type: 'build-hidden'; id: number; toPlan: number[]; targets: HideTarget[]; prune: boolean }
  /** Draw order of the last hidden set for an eye in the capture's own frame. */
  | { type: 'sort-hidden'; id: number; eye: [number, number, number] }
  | { type: 'build'; id: number; base: string; toPlan: number[]; windows: VisWindow[]; region: VisRegion; prune: boolean };

export type CutWorkerReply =
  | { type: 'hidden-built'; id: number; under: SetData; over: SetData; fills: HideFill[]; ms: number }
  /** The same without the splats that never show there (hidePrune), after 'hidden-built', in order for the eye last sorted for. */
  | { type: 'hidden-pruned'; id: number; under: SetData; over: SetData; ms: number; eyes: number }
  | { type: 'hidden-failed'; id: number; error: string }
  | { type: 'hidden-sorted'; id: number; under: Uint32Array; over: Uint32Array }
  | { type: 'loaded'; ok: true; count: number; ms: number }
  | { type: 'loaded'; ok: false; error: string }
  /** A set; `prunedFrom` when it is already pruned (a saved pruning reused), giving the full set's size. */
  | { type: 'built'; id: number; data: SetData; count: number; ms: number; prunedFrom?: number }
  /** The same set without the splats that never show (cutPrune), after 'built'. */
  | { type: 'pruned'; id: number; data: SetData; count: number; ms: number; eyes: number };
