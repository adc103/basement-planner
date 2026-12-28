import type { Plan } from '../core/plan.js';
import { say } from '../app/say.js';
import { feedback } from '../input/feedback.js';
import type { Entity } from '@iwsdk/core';
import { AppState, Selection, Tool } from '../app-state-component.js';
import { appContext } from '../app/context.js';
import { changedWallLayerMask, saveShowPrefs } from '../app/show-layers.js';

/** Counts only when they tell you something. */
export function applyLabel(kept: number, count: number): string {
  if (count <= 1) return 'Apply';
  return kept === count ? `Apply all ${count}` : `Apply ${kept} of ${count}`;
}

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

export function singleFurnitureMove(proposal: import('../core/proposal.js').Proposal | null) {
  const change = proposal?.changes[0];
  return proposal?.changes.length === 1 && change?.kind === 'relocateFixture' ? change : undefined;
}

/** Keep inspecting the same piece when a preview swaps the visible representation. */
export function syncFurnitureSelection(app: Entity, before: Plan, after: Plan) {
  const id = app.getValue(AppState, 'selectedId');
  const kind = app.getValue(AppState, 'selectedKind');
  if (kind === Selection.Fixture) {
    const previous = before.fixtures.find(fixture => fixture.id === id);
    const original = previous?.shape === 'box' ? previous.relocatedFrom : undefined;
    const restored = original && !after.fixtures.some(fixture => fixture.id === id) &&
      after.fixtures.find(fixture => fixture.id === original);
    const moved = after.fixtures.find(fixture => fixture.shape === 'box' && fixture.relocatedFrom === id &&
      !before.fixtures.some(previousFixture => previousFixture.id === fixture.id));
    if (restored || moved) {
      app.setValue(AppState, 'selectedId', (restored || moved)!.id);
      return;
    }
    const hidden = after.hiddenRegions.find(region => region.fixtureId === id);
    if (hidden && !before.hiddenRegions.some(region => region.id === hidden.id)) {
      app.setValue(AppState, 'selectedKind', Selection.HiddenRegion);
      app.setValue(AppState, 'selectedId', hidden.id);
    }
  } else if (kind === Selection.HiddenRegion && !after.hiddenRegions.some(region => region.id === id)) {
    const fixtureId = before.hiddenRegions.find(region => region.id === id)?.fixtureId;
    if (fixtureId && after.fixtures.some(fixture => fixture.id === fixtureId)) {
      app.setValue(AppState, 'selectedKind', Selection.Fixture);
      app.setValue(AppState, 'selectedId', fixtureId);
    }
  }
}

/** Run the same review action from the inspector, wrist dock or chat. */
export function runProposalAction(app: Entity, action: ProposalAction, side?: 'before' | 'after'): string | null {
  const session = appContext().session;
  const { review, store } = session;
  if (!review.activeProposal || !review.isCurrent(store.plan)) return 'The plan changed. Create a new proposal.';
  const shown = review.effectivePlan(store.plan);
  if (action === 'compare') {
    review.clearComparisonFade();
    review.previewCompareMode = side ?? (review.previewCompareMode === 'after' ? 'before' : 'after');
    syncFurnitureSelection(app, shown, review.effectivePlan(store.plan));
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
      status = `Saved as "${saved.name}". See it in View > Saved layouts.`;
    } catch (error) {
      return error instanceof Error ? error.message : 'Could not save the layout.';
    }
  } else {
    review.discard();
    status = 'Proposal discarded.';
  }
  syncFurnitureSelection(app, shown, review.effectivePlan(store.plan));
  if (!app.getValue(AppState, 'workspaceOpen')) app.setValue(AppState, 'tool', Tool.Select);
  say(app, status);
  return status;
}
