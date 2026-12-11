import { newId, type Plan } from './plan.js';
import { isScriptModel } from './proceduralModel.js';
import type { Proposal } from './proposal.js';
import type { AIViewer } from './aiContext.js';

export function artifactFixture(snapshot: Proposal) {
  return snapshot.changes.find(c=>c.kind==='placeFixture'&&c.fixture.shape==='box'&&snapshot.changes.some(m=>m.kind==='defineModel'&&m.id===c.fixture.assetId&&isScriptModel(m.model)));
}

export function copyArtifactProposal(plan:Plan,snapshot:Proposal,viewer:AIViewer):Proposal|undefined{
  const placement=artifactFixture(snapshot);
  if(placement?.kind!=='placeFixture'||placement.fixture.shape!=='box')return;
  const model=snapshot.changes.find(c=>c.kind==='defineModel'&&c.id===placement.fixture.assetId);
  if(model?.kind!=='defineModel')return;
  const reuse=JSON.stringify(plan.models[model.id])===JSON.stringify(model.model);
  const id=reuse?model.id:newId('model');
  return {summary:'Place copy of '+placement.fixture.label,changes:[
    ...(reuse?[]:[{...structuredClone(model),id}]),
    {kind:'placeFixture',fixture:{...structuredClone(placement.fixture),id:newId('fx'),assetId:id,x:viewer.inFrontPoint[0],y:viewer.inFrontPoint[1],z:0,yaw:viewer.facingViewerYaw,attachment:{kind:'floor'},locked:false}},
  ]};
}
export function artifactChips(proposal:Proposal):string[]{
  const chips:string[]=[];
  const walls=proposal.changes.filter(c=>c.kind==='addWall').length;
  if(walls)chips.push('+'+walls+(walls===1?' Wall':' Walls'));
  const doors=proposal.changes.filter(c=>c.kind==='addOpening').length;
  if(doors)chips.push('+'+doors+' Openings');
  for(const c of proposal.changes){
    if(c.kind==='placeFixture')chips.push('New '+(c.fixture.label||c.fixture.category));
    if(c.kind==='floorFinish'||c.kind==='setDefaultFloorFinish')chips.push(c.finish==='none'?'Unfinished floor':c.finish==='lvp'?'LVP floor':c.finish[0].toUpperCase()+c.finish.slice(1)+' floor');
  }
  return chips.length?chips.slice(0,4):[proposal.changes.length+' changes'];
}
