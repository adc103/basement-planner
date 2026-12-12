import type { PlanSession } from './planSession.js';
import { PlanEditTarget } from './edit-target.js';
import { applyProposal } from '../core/proposal.js';
import { materialProposal, resolveSpatialSurface, type SurfaceAction } from '../core/spatialUI.js';

type MaterialAction=Extract<SurfaceAction,{kind:'previewMaterial'}>;

/** A swatch never writes to the committed store, even while comparing Before.
 * Use the ordinary proposal validator for both new and existing previews. */
export function previewSpatialMaterial(session:Pick<PlanSession,'store'|'review'>,target:PlanEditTarget,action:MaterialAction):string {
  const {store,review}=session;
  const current=review.isCurrent(store.plan)?review.previewPlan!:store.plan;
  const checked=resolveSpatialSurface({id:'local-material',title:'Preview material',anchor:{kind:'viewer'},
    blocks:[{kind:'actions',items:[{label:'Preview',variant:'primary',action}]}]},current);
  const block=checked.blocks[0];
  if(block.kind!=='actions'||block.items[0].action.kind!=='previewMaterial')throw Error('Invalid material action.');
  const local=block.items[0].action;
  const proposal=materialProposal(current,local.target,local.material);
  const next=applyProposal(current,proposal);
  if(review.isCurrent(store.plan)){
    review.previewCompareMode='after';
    if(next!==current){
      target.edit('Preview '+local.material.label,d=>{Object.assign(d,next);});
      if(review.previewPlan===current)throw Error('This material could not be previewed.');
    }
  }else{
    if(next===current)return 'Already selected.';
    review.propose(store.plan,proposal);
  }
  return 'Preview: '+local.material.label+'. Apply to keep it.';
}
