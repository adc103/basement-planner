import type {HiddenRegion} from '../core/plan.js';
import type { VisRegion, VisWindow } from '../core/splatVisibility.js';

/** Messages to and from the cut-splat worker (kept apart from the worker itself, which installs a message handler). */
export type CutWorkerRequest =
  | { type: 'load'; key: string; bytes: Uint8Array; maxDegree: number }
  | {type:'build-hidden';id:number;toPlan:number[];regions:HiddenRegion[]}
  | { type: 'build'; id: number; base: string; toPlan: number[]; windows: VisWindow[]; region: VisRegion; prune: boolean };

export type CutWorkerReply =
  | {type:'hidden-built';id:number;data:Float32Array}
  | { type: 'loaded'; ok: true; count: number; ms: number }
  | { type: 'loaded'; ok: false; error: string }
  /** A set; `prunedFrom` when it is already pruned (a saved pruning reused), giving the full set's size. */
  | { type: 'built'; id: number; data: Float32Array; count: number; ms: number; prunedFrom?: number }
  /** The same set without the splats that never show (cutPrune), after 'built'. */
  | { type: 'pruned'; id: number; data: Float32Array; count: number; ms: number; eyes: number };
