import type { AIResult } from '../ai/service.js';
import type { AISelection, AIViewer, AIDetectedObject } from '../core/aiContext.js';
import { validSubject, type previewCommand } from '../core/ai-followup.js';
import type { Plan } from '../core/plan.js';
import { applyProposal, type Proposal } from '../core/proposal.js';
import { proposalProblems } from '../core/proposal-check.js';
import type { SurfaceAction } from '../core/spatialUI.js';
import { formatLength } from '../core/units.js';
import type { PlanEditTarget } from './edit-target.js';
import type { PlanSession } from './planSession.js';
import { previewSpatialMaterial } from './spatial-surface-actions.js';

type Command = NonNullable<ReturnType<typeof previewCommand>>;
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

  revise(session: Session, edit: PlanEditTarget, command: Command, selection: AISelection | null,
    viewer: Pick<AIViewer,'forward'|'right'>, detected: readonly AIDetectedObject[]): AIResult {
    const {store,review} = session;
    const base = store.plan;
    const plan = review.previewPlan;
    if (!plan || !review.isEditingPreview(base) || !review.keptCount)
      return {reply:'Show the active After preview first. Nothing changed.'};
    if (edit.editing) return {reply:'Finish moving the object first. Nothing changed.'};
    try {
      if (command.kind==='door') return restoreDoor(session,edit,selection);
      if (command.kind==='color') {
        const choices = this.colors;
        if (!choices?.other || choices.owner!==review.activeProposal || choices.plan!==plan)
          return {reply:'Tap two colors on the same surface first, then I can switch between them.'};
        const {target,material} = choices.other;
        const kind = target.kind==='room-floor' || target.kind==='room-ceiling' ? 'room' : target.kind;
        if (selection && (!('id' in target) || selection.id!==target.id || selection.kind!==kind))
          return {reply:'Those colors belong to a different surface. Choose a swatch on this one first.'};
        this.swatch(session,edit,choices.other);
        return {reply:'Previewing '+material.label+' again. Apply to keep it.',
          focus:kind!=='default-floor' && 'id' in target ? [{kind,id:target.id,label:material.label}] : undefined};
      }
      const subject=validSubject(plan,selection);
      const f=subject?.kind==='fixture' && plan.fixtures.find(x=>x.id===subject.id);
      if (!f || f.kind!=='new' || f.shape!=='box' || f.locked || f.attachment.kind!=='floor')
        return {reply:'Select one unlocked piece of planned furniture to move. Nothing changed.'};
      const {direction,distance}=command;
      const axis = direction==='left' || direction==='right' ? viewer.right : viewer.forward;
      const amount = direction==='left' || direction==='back' ? -distance : distance;
      const x=f.x+amount*axis[0], y=f.y+amount*axis[1];
      const summary='Move '+(f.label || f.category)+' '+formatLength(distance,8)+' '+direction;
      const next=applyProposal(plan,{summary,changes:[{kind:'patchFixture',id:f.id,patch:{x,y}}]});
      const problems=proposalProblems(plan,next,detected);
      if (problems.length) return {reply:problems[0].text+' I left the preview unchanged.',
        focus:[{kind:'fixture',id:f.id,label:'Unchanged'}]};
      const validated = next.fixtures.find(item=>item.id===f.id)!;
      if (Math.abs(validated.x-x)>.001 || Math.abs(validated.y-y)>.001)
        return {reply:'That distance doesn’t fit in the plan. I left the preview unchanged.'};
      edit.edit(summary,draft=>{
        const item=draft.fixtures.find(item=>item.id===f.id)!;
        item.x=x;
        item.y=y;
      });
      if (review.previewPlan===plan) return {reply:'I couldn’t move that item. The preview is unchanged.'};
      review.clearComparisonFade();
      return {reply:'Moved the '+(f.label || f.category)+' '+formatLength(distance,8)+' '+direction+' in the preview.',
        focus:[{kind:'fixture',id:f.id,label:formatLength(distance,8)+' '+direction}]};
    } catch {
      return {reply:'That adjustment conflicts with the current preview. Review the changes or undo the last edit first.'};
    }
  }
}

function restoreDoor({store,review}: Session, edit: PlanEditTarget, selection: AISelection | null): AIResult {
  const plan = review.previewPlan!;
  const candidates = store.plan.openings.filter(o=>o.type==='door' && review.changedOpenings.has(o.id) &&
    (!selection || (selection.kind==='door' && selection.id===o.id)));
  if (candidates.length!==1) return {reply:'Select one changed door or drop its change in the checklist. Nothing changed.'};
  const door=candidates[0];
  const indices: number[]=[];
  const changes=review.activeProposal!.changes;
  for (let i=0;i<changes.length;i++) {
    const target=review.changeTarget(i);
    if (target?.kind==='door' && target.id===door.id) indices.push(i);
  }
  const wall=plan.walls.find(w=>w.id===door.wallId);
  const savedWall=store.plan.walls.find(w=>w.id===door.wallId);
  const current=plan.openings.find(o=>o.id===door.id);
  const originalPreview=review.captureEditState()!.unadjusted.openings.find(o=>o.id===door.id);
  if (!wall || !savedWall || wall.demolish || wall.a!==savedWall.a || wall.b!==savedWall.b ||
      [wall.a,wall.b].some(id=>plan.nodes.find(n=>n.id===id)!==store.plan.nodes.find(n=>n.id===id)) ||
      indices.length!==1 ||
      JSON.stringify(current)!==JSON.stringify(originalPreview))
    return {reply:'That door has linked or manual edits. Review them in the checklist first. Nothing changed.'};
  edit.toggleChange(indices[0],false);
  return {reply:'Restored the original door in the preview. You can undo this.',
    focus:[{kind:'door',id:door.id,label:'Original door'}]};
}
