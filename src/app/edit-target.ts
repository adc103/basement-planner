import type { Draft } from 'immer';
import type { Plan } from '../core/plan.js';
import type { PreviewEditState, ProposalRequestState, ProposalReview } from '../core/proposal.js';
import type { SurfaceTarget, SurfaceMaterial } from '../core/spatialUI.js';
import { appContext } from './context.js';
import type { PlanSession } from './planSession.js';

const HISTORY_LIMIT = 20;
export class PlanEditTarget {
  private group: 'preview' | 'base' | null = null;
  private groupRecorded = false;
  private groupOwner: unknown;
  private previewUndo: PreviewEditState[] = [];
  private previewRedo: PreviewEditState[] = [];
  private previewOwner: unknown;
  private previewRevision=-1;
  constructor(private readonly session: PlanSession) {}
  get plan(): Plan { return this.session.review.effectivePlan(this.session.store.plan); }
  get editing(): boolean {
    if (this.group === 'base') return this.session.store.editing;
    return this.group === 'preview' && this.groupOwner === this.session.review.activeProposal
      && this.session.review.isEditingPreview(this.session.store.plan);
  }
  get blocked() { return this.session.store.blocked; }
  private syncOwner(): boolean {
    const {store, review} = this.session;
    const owner = review.isCurrent(store.plan) ? review.activeProposal : null;
    if (owner !== this.previewOwner||review.previewRevision!==this.previewRevision) {
      this.previewRevision=review.previewRevision;
      this.previewUndo.length = this.previewRedo.length = 0;
      this.previewOwner = owner;
    }
    return owner !== null;
  }
  private push(stack: PreviewEditState[], plan: PreviewEditState): void {
    if (stack.length >= HISTORY_LIMIT) stack.shift();
    stack.push(plan);
  }
  /** Expose recent preview history as bounded changes, never entire snapshots. */
  recentPreviewEdits() {
    if (!this.syncOwner()) return [];
    const history=this.previewUndo.slice(-5);
    const current=this.session.review.captureEditState()!;
    return history.map((old,i)=>{
      const next=history[i+1] ?? current;
      const changed: {kind:string;id:string;before?:unknown;after?:unknown}[]=[];
      for (const kind of ['fixtures','walls','nodes','openings','rooms','cutouts','hiddenRegions'] as const) {
        const items=new Map<string, {id:string}>();
        for (const item of old.after[kind]) items.set(item.id,item);
        for (const item of next.after[kind]) {
          const before=items.get(item.id);
          if (before!==item && changed.length<6 && JSON.stringify(before)!==JSON.stringify(item))
            changed.push({kind,id:item.id,before,after:item});
          items.delete(item.id);
        }
        for (const [id,before] of items) if (changed.length<6) changed.push({kind,id,before});
      }
      return {changed, toggled:next.included.flatMap((kept,index)=>old.included[index]===kept?[]:[{index,kept}])};
    });
  }

  publishPreview(draft: ProposalReview, request: ProposalRequestState, fade: number | null): boolean {
    const {store,review}=this.session;
    if (this.group || store.plan!==request.base || !review.matchesRequest(store.plan,request) ||
        !review.isEditingPreview(store.plan) || review.comparisonFade!==fade ||
        draft.activeProposal!==review.activeProposal || !this.syncOwner()) return false;
    const old=review.captureEditState(), next=draft.captureEditState();
    if (!old || !next || !review.restoreEditState(store.plan,next)) return false;
    this.push(this.previewUndo,old);
    this.previewRedo.length=0;
    return true;
  }

  get canUndo(): boolean { return this.syncOwner() ? this.previewUndo.length > 0 : this.session.store.canUndo; }
  get canRedo(): boolean { return this.syncOwner() ? this.previewRedo.length > 0 : this.session.store.canRedo; }
  edit<T>(label: string, recipe: (draft: Draft<Plan>) => T): T {
    const {store, review} = this.session;
    this.syncOwner();
    if (review.isEditingPreview(store.plan)) {
      if (this.group === 'base' || (this.group === 'preview' && this.groupOwner !== review.activeProposal)) return undefined as T;
      let result: T = undefined as T;
      const previous = review.captureEditState()!;
      if (!review.editPreview(store.plan, d => { result = recipe(d); })) return undefined as T;
      if (previous.after !== review.previewPlan && (!this.group || !this.groupRecorded)) {
        this.push(this.previewUndo, previous);
        this.previewRedo.length = 0;
        this.groupRecorded = !!this.group;
      }
      return result;
    }
    if (this.group === 'preview' || review.isCurrent(store.plan)) return undefined as T;
    return store.edit(label, recipe);
  }
  toggleChange(index: number, checked: boolean): void {
    this.end();
    const { store, review } = this.session;
    this.syncOwner();
    const previous = review.captureEditState();
    review.toggleChange(store.plan, index, checked);
    const next = review.captureEditState();
    if (previous && next && previous.requested.some((value, i) => value !== next.requested[i])) {
      this.push(this.previewUndo, previous);
      this.previewRedo.length = 0;
    }
  }
  previewMaterial(target:SurfaceTarget,material:SurfaceMaterial):void{
    const {store,review}=this.session;
    this.syncOwner();
    const previous=review.isCurrent(store.plan)?review.captureEditState():null;
    review.previewMaterial(store.plan,target,material);
    if(previous&&previous.after!==review.previewPlan){this.push(this.previewUndo,previous);this.previewRedo.length=0;}
  }
  begin(label: string): void {
    this.end();
    const {store, review} = this.session;
    this.syncOwner();
    this.groupRecorded = false;
    if (review.isEditingPreview(store.plan)) { this.group = 'preview'; this.groupOwner = review.activeProposal; }
    else if (!review.isCurrent(store.plan)) { this.group = 'base'; store.begin(label); }
  }
  end(): void {
    if (this.group === 'base') this.session.store.end();
    this.group = null;
    this.groupOwner = null;
  }
  private step(from: PreviewEditState[], to: PreviewEditState[]): string | null {
    const {store, review} = this.session;
    const previous = from.at(-1), current = review.captureEditState();
    if (!previous || !current) return null;
    const mode = review.previewCompareMode;
    review.previewCompareMode = 'after';
    if (!review.restoreEditState(store.plan, previous)) {
      review.previewCompareMode = mode;
      return null;
    }
    from.pop();
    this.push(to, current);
    return 'Preview edit';
  }
  undo(): string | null {
    this.end();
    return this.syncOwner() ? this.step(this.previewUndo, this.previewRedo) : this.session.store.undo();
  }
  redo(): string | null {
    this.end();
    return this.syncOwner() ? this.step(this.previewRedo, this.previewUndo) : this.session.store.redo();
  }
}
const targets = new WeakMap<PlanSession, PlanEditTarget>();
export function editTarget(): PlanEditTarget {
  const session = appContext().session;
  let target = targets.get(session);
  if (!target) { target = new PlanEditTarget(session); targets.set(session,target); }
  return target;
}
