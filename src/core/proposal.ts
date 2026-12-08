import { produce } from 'immer';
import { z } from 'zod';
import { FINISHES, type Plan } from './plan.js';
import { setWallHeight } from './ops.js';
import type { PlanStore } from './store.js';

export const ProposalSchema = z.object({
  summary: z.string().trim().min(1).max(240),
  changes: z.array(z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('wallHeight'), id: z.string(), height: z.number().min(24).max(240) }),
    z.object({ kind: z.literal('floorFinish'), id: z.string(), finish: z.enum(FINISHES) }),
  ])).min(1).max(50),
});
export type Proposal = z.infer<typeof ProposalSchema>;

export function applyProposal(plan: Plan, proposal: Proposal): Plan {
  return produce(plan, (draft) => {
    for (const change of proposal.changes) {
      if (change.kind === 'wallHeight') {
        if (!draft.walls.some((wall) => wall.id === change.id && wall.kind === 'new' && !wall.demolish)) {
          throw new Error('Choose a planned wall for this preview.');
        }
        const top = Math.max(0, ...draft.openings.filter((opening) => opening.wallId === change.id).map((opening) => opening.sill + opening.height));
        if (change.height < top) throw new Error('The wall must be taller than its openings.');
        setWallHeight(draft, change.id, change.height);
      } else {
        const room = draft.rooms.find((item) => item.id === change.id);
        if (!room) throw new Error('This room is no longer in the plan.');
        room.finish = change.finish;
      }
    }
  });
}

export class ProposalReview {
  activeProposal: Proposal | null = null;
  previewCompareMode: 'after' | 'before' = 'after';
  private base: Plan | null = null;
  private after: Plan | null = null;
  changedWalls = new Set<string>();
  changedRooms = new Set<string>();

  propose(plan: Plan, input: unknown): void {
    const next = ProposalSchema.parse(input);
    const after = applyProposal(plan, next);
    if (after === plan) throw new Error('This proposal would make no changes.');
    this.base = plan;
    this.after = after;
    this.activeProposal = next;
    this.previewCompareMode = 'after';
    this.changedWalls = new Set(next.changes.filter((c) => c.kind === 'wallHeight').map((c) => c.id));
    this.changedRooms = new Set(next.changes.filter((c) => c.kind === 'floorFinish').map((c) => c.id));
  }

  isCurrent(plan: Plan): boolean {
    return this.activeProposal !== null && this.base === plan;
  }

  effectivePlan(plan: Plan): Plan {
    return this.base === plan && this.previewCompareMode === 'after' ? this.after ?? plan : plan;
  }

  apply(store: PlanStore): boolean {
    if (!this.activeProposal || !this.after || this.base !== store.plan) {
      this.discard();
      return false;
    }
    const next = this.after;
    this.discard();
    store.replace('Apply design proposal', { ...next, updatedAt: new Date().toISOString() });
    return true;
  }

  discard(): void {
    this.base = this.after = this.activeProposal = null;
    this.changedWalls.clear();
    this.changedRooms.clear();
    this.previewCompareMode = 'after';
  }
}
