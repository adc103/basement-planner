import type { PlanSession } from './planSession.js';
import { PlanEditTarget } from './edit-target.js';
import { applyProposal } from '../core/proposal.js';
import { materialProposal, resolveSpatialSurface, validateParam, type SurfaceAction } from '../core/spatialUI.js';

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
    review.clearComparisonFade();review.previewCompareMode='after';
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

/** Numeric edits share the validator and the preview edit/undo transaction. */
export function setSpatialParam(session:Pick<PlanSession,'store'|'review'>,target:PlanEditTarget,action:Extract<SurfaceAction,{kind:'setParam'}>):string{
  const {store,review}=session,{bind,value}=action;
  validateParam(bind,value);
  if(bind.kind==='proposal'){
    if(!review.isCurrent(store.plan))throw Error('No current proposal to compare.');
    review.setComparisonFade(value);
    return 'Compare before / after: '+Math.round(value*100)+'%';
  }
  const current=review.isCurrent(store.plan)?review.previewPlan!:store.plan;
  const proposal=bind.kind==='fixture'
    ? {summary:'Adjust '+bind.property,changes:[{kind:'patchFixture' as const,id:bind.id,patch:{[bind.property]:value}}]}
    : (()=>{const region=current.hiddenRegions.find(r=>r.id===bind.id&&!r.locked);if(!region)throw Error('That hidden region is missing or locked.');return {summary:'Adjust brightness',changes:[{kind:'hideRealRegion' as const,region:{...region,brightness:value}}]};})();
  const next=applyProposal(current,proposal);
  if(review.isCurrent(store.plan)){
    review.clearComparisonFade();review.previewCompareMode='after';
    if(next!==current){
      target.edit(proposal.summary,d=>{Object.assign(d,next);});
      if(review.previewPlan===current)throw Error('That adjustment could not be previewed.');
    }
  }else if(next!==current)review.propose(store.plan,proposal);
  return proposal.summary+' previewed. Apply to keep it.';
}
