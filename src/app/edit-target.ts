import type { Draft } from 'immer';
import type { Plan } from '../core/plan.js';
import { appContext } from './context.js';
import type { PlanSession } from './planSession.js';

class PlanEditTarget {
  private group: 'preview' | 'base' | null = null;
  private previewUndo?: Plan;
  private previewOwner?: unknown;
  constructor(private readonly session: PlanSession) {}
  get plan(): Plan { return this.session.review.effectivePlan(this.session.store.plan); }
  get blocked() { return this.session.store.blocked; }
  edit<T>(label: string, recipe: (draft: Draft<Plan>) => T): T {
    const {store, review} = this.session;
    if (review.isEditingPreview(store.plan)) {
      if(this.group==='base'||(this.group==='preview'&&this.previewOwner!==review.activeProposal))return undefined as T;
      let result: T = undefined as T;
      const previous = review.previewPlan!;
      if (!review.editPreview(store.plan, d => { result = recipe(d); })) return undefined as T;
      if (!this.group && previous !== review.previewPlan) {this.previewUndo = previous;this.previewOwner=review.activeProposal;}
      return result;
    }
    if (this.group === 'preview') return undefined as T;
    return store.edit(label, recipe);
  }
  begin(label: string): void {
    this.end();
    const {store, review} = this.session;
    if (review.isEditingPreview(store.plan)) { this.group = 'preview'; this.previewUndo = review.previewPlan!;this.previewOwner=review.activeProposal; }
    else { this.group = 'base'; store.begin(label); }
  }
  end(): void {
    if (this.group === 'base') this.session.store.end();
    this.group = null;
  }
  undo(): string | null {
    const {store, review} = this.session;
    if (review.isEditingPreview(store.plan)) {
      const previous = this.previewOwner===review.activeProposal?this.previewUndo:undefined;
      this.previewUndo = undefined;
      return previous && review.editPreview(store.plan, d => { Object.assign(d, previous); }) ? 'Preview edit' : null;
    }
    return store.undo();
  }
}
const targets = new WeakMap<PlanSession, PlanEditTarget>();
export function editTarget(): PlanEditTarget {
  const session = appContext().session;
  let target = targets.get(session);
  if (!target) { target = new PlanEditTarget(session); targets.set(session,target); }
  return target;
}
