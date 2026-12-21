import { say } from '../app/say.js';
import { feedback } from '../input/feedback.js';
import type { Entity } from '@iwsdk/core';
import { AppState, Tool } from '../app-state-component.js';
import { appContext } from '../app/context.js';
import { changedWallLayerMask, saveShowPrefs } from '../app/show-layers.js';

export const PROPOSAL_ACTIONS = ['apply', 'compare', 'save-variant', 'discard'] as const;
export type ProposalAction = (typeof PROPOSAL_ACTIONS)[number];

// A walkthrough has no room editing tool. The wrist remains available and
// selection stays intact even if an added item disappears in Before.
export function viewProposalInRoom(app: Entity): void {
  const { store, review } = appContext().session;
  if (!review.isCurrent(store.plan)) return;
  review.clearComparisonFade();
  app.setValue(AppState, 'workspaceOpen', false);
  app.setValue(AppState, 'workspaceMarking', false);
  app.setValue(AppState, 'workspaceCamera', false);
  app.setValue(AppState, 'tool', Tool.Walkthrough);
}

/** The same review actions serve the wrist dock and the inline workspace. */
export function runProposalAction(app: Entity, action: ProposalAction): string | null {
  const session = appContext().session;
  const { review, store } = session;
  if (!review.activeProposal || !review.isCurrent(store.plan)) return 'The plan changed. Create a new proposal.';
  if (action === 'compare') {
    review.clearComparisonFade();
    review.previewCompareMode = review.previewCompareMode === 'after' ? 'before' : 'after';
    return null;
  }
  let status: string;
  if (action === 'apply') {
    if (!review.keptCount) return 'Select at least one proposal change to apply.';
    const floors = review.changedRooms.size > 0 || review.changedDefaultFloor;
    const hidden = review.changedHiddenRegions.size > 0;
    const ceilings = review.changedCeilings.size > 0;
    const walls =
      changedWallLayerMask(store.plan, review.changedWalls) |
      changedWallLayerMask(review.previewPlan!, review.changedWalls);
    const applied = review.apply(store);
    if (applied && walls) {
      if (walls & 1) app.setValue(AppState, 'showRealWalls', true);
      if (walls & 2) app.setValue(AppState, 'showPlanWalls', true);
      saveShowPrefs(app);
    }
    if (applied) {
      app.setValue(AppState, 'workspaceClearMarks', true);
      feedback.emit('commit');
    }
    if (applied && ceilings) app.setValue(AppState, 'showCeilings', true);
    if (applied && (floors || ceilings)) {
      if (floors) app.setValue(AppState, 'showFloorFinishes', true);
      saveShowPrefs(app);
    }
    if (applied && hidden) {
      app.setValue(AppState, 'showHiddenRegions', true);
      saveShowPrefs(app);
    }
    status = applied
      ? hidden
        ? 'Proposal applied. Visual removal only; physical objects remain.'
        : 'Proposal applied. Undo restores the previous plan.'
      : 'The plan changed. Create a new proposal.';
  } else if (action === 'save-variant') {
    if (!review.keptCount) return 'Select at least one proposal change to save.';
    try {
      const saved = session.savePlanAsVariant(review.previewPlan!, review.activeProposal.summary);
      review.discard();
      status = `Saved as variant "${saved.name}". Switch layouts in Companion > Plans & Variants.`;
    } catch (error) {
      return error instanceof Error ? error.message : 'Could not save the variant.';
    }
  } else {
    review.discard();
    status = 'Proposal discarded.';
  }
  if (!app.getValue(AppState, 'workspaceOpen')) app.setValue(AppState, 'tool', Tool.Select);
  say(app, status);
  return status;
}
