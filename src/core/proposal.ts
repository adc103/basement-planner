import { produce } from 'immer';
import { z } from 'zod';
import { FINISHES, FixtureSchema, OpeningSchema, PAINTS, type Plan } from './plan.js';
import { addOpening, addWallBetween, placeFixture, setWallHeight, setWallRemoved, updateFixture } from './ops.js';
import type { PlanStore } from './store.js';

const point = z.object({ x: z.number(), y: z.number() });
const fixtureMove = z.object({
  x: z.number().optional(), y: z.number().optional(), z: z.number().optional(),
  attachment: z.union([z.object({ kind: z.literal('floor') }), z.object({
    kind: z.literal('wall'), wallId: z.string(), offset: z.number(), side: z.union([z.literal(1), z.literal(-1)]),
  })]).optional(),
});
const fixtureSize = z.object({
  width: z.number().positive().optional(), depth: z.number().positive().optional(),
  height: z.number().positive().optional(), z: z.number().optional(),
});

export const ProposalSchema = z.object({
  summary: z.string().trim().min(1).max(240),
  changes: z.array(z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('wallHeight'), id: z.string(), height: z.number().min(24).max(240) }),
    z.object({ kind: z.literal('floorFinish'), id: z.string(), finish: z.enum(FINISHES) }),
    // The optional ref can be used as a wallId later in this proposal.
    z.object({ kind: z.literal('addWall'), ref: z.string().min(1).optional(), a: point, b: point, height: z.number().min(24).max(240).optional(), thickness: z.number().min(0.5).max(36).optional() }),
    z.object({ kind: z.literal('addOpening'), opening: OpeningSchema.pick({ type: true, wallId: true, offset: true, width: true, height: true, sill: true, hinge: true, swing: true }) }),
    z.object({ kind: z.literal('markWallForRemoval'), id: z.string() }),
    z.object({ kind: z.literal('setWallPaint'), id: z.string(), paint: z.enum(PAINTS).nullable() }),
    z.object({ kind: z.literal('placeFixture'), fixture: FixtureSchema }),
    z.object({ kind: z.literal('moveFixture'), id: z.string(), move: fixtureMove.refine((value) => Object.keys(value).length > 0) }),
    z.object({ kind: z.literal('resizeFixture'), id: z.string(), size: fixtureSize.refine((value) => Object.keys(value).length > 0) }),
  ])).min(1).max(50),
});
export type Proposal = z.infer<typeof ProposalSchema>;

export function applyProposal(plan: Plan, input: unknown): Plan {
  const proposal = ProposalSchema.parse(input);
  return produce(plan, (draft) => {
    const walls = new Map<string, string>();
    const wallId = (id: string) => walls.get(id) ?? id;
    const wallForEdit = (id: string) => {
      const wall = draft.walls.find((item) => item.id === wallId(id));
      if (!wall || wall.locked || wall.demolish) throw new Error('Choose a wall that is staying and unlocked.');
      return wall;
    };
    for (const change of proposal.changes) {
      switch (change.kind) {
        case 'wallHeight': {
          const wall = wallForEdit(change.id);
          if (wall.kind !== 'new') throw new Error('Choose a planned wall for this preview.');
          const openings = draft.openings.filter((o) => o.wallId === wall.id).map((o) => o.sill + o.height);
          const fixtures = draft.fixtures.flatMap((f) => f.shape === 'rect' && f.attachment.wallId === wall.id ? [f.z + f.height] : []);
          if (change.height < Math.max(0, ...openings, ...fixtures)) throw new Error('The wall must be taller than its openings and fixtures.');
          setWallHeight(draft, wall.id, change.height);
          break;
        }
        case 'floorFinish': {
          const room = draft.rooms.find((item) => item.id === change.id);
          if (!room || room.locked) throw new Error('This room is no longer in the plan or is locked.');
          room.finish = change.finish;
          break;
        }
        case 'addWall': {
          if (change.ref && (walls.has(change.ref) || draft.walls.some((w) => w.id === change.ref))) throw new Error('Wall references must be unique.');
          const id = addWallBetween(draft, change.a, change.b, {
            height: change.height ?? draft.settings.wallHeight, thickness: change.thickness ?? draft.settings.wallThickness,
          });
          if (!id) throw new Error('The planned wall overlaps an existing segment or is too short.');
          if (change.ref) walls.set(change.ref, id);
          break;
        }
        case 'addOpening': {
          const wall = wallForEdit(change.opening.wallId);
          if (!addOpening(draft, { ...change.opening, wallId: wall.id })) throw new Error('That opening does not fit.');
          break;
        }
        case 'markWallForRemoval': {
          const wall = wallForEdit(change.id);
          if (wall.kind !== 'existing') throw new Error('Only real walls can be marked for removal.');
          setWallRemoved(draft, wall.id, true);
          break;
        }
        case 'setWallPaint':
          wallForEdit(change.id).paint = change.paint;
          break;
        case 'placeFixture': {
          const f = change.fixture;
          const attachment = f.attachment.kind === 'wall' ? { ...f.attachment, wallId: wallForEdit(f.attachment.wallId).id } : f.attachment;
          placeFixture(draft, { ...f, attachment, kind: 'new', source: 'manual', scanKey: undefined, locked: false }, f.id);
          break;
        }
        case 'moveFixture': {
          const attachment = change.move.attachment;
          const move = attachment?.kind === 'wall' ? { ...change.move, attachment: { ...attachment, wallId: wallForEdit(attachment.wallId).id } } : change.move;
          updateFixture(draft, change.id, move);
          break;
        }
        case 'resizeFixture':
          updateFixture(draft, change.id, change.size);
          break;
      }
    }
  });
}

export function changedIds<T extends { id: string }>(before: readonly T[], after: readonly T[]): Set<string> {
  const old = new Map(before.map((item) => [item.id, item]));
  const added = new Map(after.map((item) => [item.id, item]));
  return new Set([...old.keys(), ...added.keys()].filter((id) => old.get(id) !== added.get(id)));
}

export class ProposalReview {
  activeProposal: Proposal | null = null;
  previewCompareMode: 'after' | 'before' = 'after';
  private base: Plan | null = null;
  private after: Plan | null = null;
  changedWalls = new Set<string>();
  changedRooms = new Set<string>();
  changedOpenings = new Set<string>();
  changedFixtures = new Set<string>();

  propose(plan: Plan, input: unknown): void {
    const next = ProposalSchema.parse(input);
    const after = applyProposal(plan, next);
    if (after === plan) throw new Error('This proposal would make no changes.');
    this.base = plan;
    this.after = after;
    this.activeProposal = next;
    this.previewCompareMode = 'after';
    this.changedWalls = changedIds(plan.walls, after.walls);
    this.changedRooms = changedIds(plan.rooms, after.rooms);
    this.changedOpenings = changedIds(plan.openings, after.openings);
    this.changedFixtures = changedIds(plan.fixtures, after.fixtures);
    const nodes = changedIds(plan.nodes, after.nodes);
    for (const w of [...plan.walls, ...after.walls]) if (nodes.has(w.a) || nodes.has(w.b)) this.changedWalls.add(w.id);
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
    this.changedOpenings.clear();
    this.changedFixtures.clear();
    this.previewCompareMode = 'after';
  }
}
