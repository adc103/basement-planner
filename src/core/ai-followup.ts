import { fixtureHiddenInDesign } from './hidden-regions.js';
import type { ProposalReview } from './proposal.js';
import type { AISelection } from './aiContext.js';
import type { Plan } from './plan.js';

type Subject = { kind: 'wall' | 'door' | 'fixture'; id: string };

export function validSubject(plan: Plan, item?: AISelection | null): Subject | null {
  if (!item) return null;
  const {kind,id} = item;
  if (kind === 'wall' && plan.walls.some(w => w.id === id && !w.demolish)) return {kind,id};
  if (kind === 'door') {
    const opening = plan.openings.find(o => o.id === id);
    if (opening && plan.walls.some(w => w.id === opening.wallId && !w.demolish)) return {kind,id};
  }
  if (kind === 'fixture' && plan.fixtures.some(f => f.id === id && f.shape !== 'point' &&
      (f.shape !== 'rect' || plan.walls.some(w=>w.id===f.attachment.wallId && !w.demolish)) &&
      (f.kind !== 'real' || !fixtureHiddenInDesign(plan,id)))) return {kind,id};
  return null;
}

// An AI turn may create one object without returning a focus callout.
// Use the actual preview diff, including IDs allocated by the plan engine.
export function singlePreviewSubject(plan: Plan, review: ProposalReview) {
  if (review.previewPlan !== plan) return null;
  const changes = review.selectedProposal?.changes;
  if (changes?.length === 1 && changes[0]?.kind === 'relocateFixture')
    return validSubject(plan, {kind: 'fixture', id: changes[0].resultId});
  if (review.changedRooms.size || review.changedCutouts.size ||
      review.changedHiddenRegions.size || review.changedDefaultFloor ||
      review.changedFixtures.size + review.changedWalls.size + review.changedOpenings.size !== 1) return null;
  for (const id of review.changedFixtures) return validSubject(plan,{kind:'fixture',id});
  for (const id of review.changedWalls) return validSubject(plan,{kind:'wall',id});
  for (const id of review.changedOpenings) return validSubject(plan,{kind:'door',id});
  return null;
}

