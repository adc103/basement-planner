import type { Plan } from '../core/plan.js';
import type { Proposal } from '../core/proposal.js';
import type { SurfaceAction } from '../core/spatialUI.js';
import type { PlanEditTarget } from './edit-target.js';
import type { PlanSession } from './planSession.js';
import { previewSpatialMaterial } from './spatial-surface-actions.js';

type Color = Extract<SurfaceAction,{kind:'previewMaterial'}>;
type Session = Pick<PlanSession,'store'|'review'>;

function sameSurface(a: Color, b: Color) {
  return a.target.kind === b.target.kind &&
    ('id' in a.target ? 'id' in b.target && a.target.id === b.target.id : true);
}

function sameColor(a: Color, b: Color) {
  return a.material.hex.toLowerCase() === b.material.hex.toLowerCase() &&
    a.material.materialId === b.material.materialId && a.material.finish === b.material.finish;
}

/** Two successful choices, scoped to a single preview and surface. Never
 * persist color history or replay actions from a replaced/undone preview. */
export class PreviewConversation {
  private colors?: { owner: Proposal; plan: Plan; current: Color; other?: Color };
  reset(): void { this.colors = undefined; }

  swatch(session: Session, edit: PlanEditTarget, action: Color): string {
    const {review} = session;
    const previous = this.colors;
    const related = previous && previous.owner === review.activeProposal &&
      previous.plan === review.previewPlan && sameSurface(previous.current,action);
    const message = previewSpatialMaterial(session,edit,action);
    if (review.activeProposal && review.previewPlan) {
      const other = related ? sameColor(previous.current,action) ? previous.other : previous.current : undefined;
      this.colors = {owner:review.activeProposal,plan:review.previewPlan,current:action,other};
    } else this.reset();
    return message;
  }

  choices({review}:Session) {
    const colors=this.colors;
    if (colors && colors.owner===review.activeProposal && colors.plan===review.previewPlan)
      return {current:colors.current,other:colors.other};
    return undefined;
  }
  remember(session:Session, choices:{current:Color;other?:Color}):void {
    const {review}=session;
    if (review.activeProposal && review.previewPlan)
      this.colors={...choices,owner:review.activeProposal,plan:review.previewPlan};
  }
}
