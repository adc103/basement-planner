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
  const assignment=[...snapshot.changes].reverse().find(c=>c.kind==='setSurfaceMaterial'&&c.target==='fixture'&&c.id===placement.fixture.id);
  const assigned=assignment?.kind==='setSurfaceMaterial'?assignment.materialId??undefined:placement.fixture.materialId;
  const material= snapshot.changes.find(c=>c.kind==='defineMaterial'&&c.id===assigned);
  const materialId=material?.kind==='defineMaterial'&&JSON.stringify(plan.materials[material.id])!==JSON.stringify(material.material)?newId('material'):assigned;
  return {summary:'Place copy of '+placement.fixture.label,changes:[
    ...(material?.kind==='defineMaterial'&&materialId!==material.id?[{...structuredClone(material),id:materialId!}]:[]),
    ...(reuse?[]:[{...structuredClone(model),id}]),
    {kind:'placeFixture',fixture:{...structuredClone(placement.fixture),id:newId('fx'),assetId:id,materialId,x:viewer.inFrontPoint[0],y:viewer.inFrontPoint[1],z:0,yaw:viewer.facingViewerYaw,attachment:{kind:'floor'},locked:false}},
  ]};
}
export function artifactChips(proposal:Proposal, materials:Plan['materials']={}):string[]{
  const chips:string[]=[];
  const walls=proposal.changes.filter(c=>c.kind==='addWall').length;
  if(walls)chips.push('+'+walls+(walls===1?' Wall':' Walls'));
  const doors=proposal.changes.filter(c=>c.kind==='addOpening').length;
  if(doors)chips.push('+'+doors+' Openings');
  for(const c of proposal.changes){
    if(c.kind==='relocateFixture')chips.push('Move real furniture');
    if(c.kind==='hideRealRegion')chips.push('Hide: '+c.region.label);
    if(c.kind==='restoreRealRegion')chips.push('Restore hidden object');
    if(c.kind==='defineMaterial'&&!chips.includes(c.material.name))chips.push(c.material.name);
    if(c.kind==='setSurfaceMaterial'&&c.materialId){const name=materials[c.materialId]?.name;if(name&&!chips.includes(name)&&!proposal.changes.some(m=>m.kind==='defineMaterial'&&m.id===c.materialId))chips.push(name);}
    if(c.kind==='placeFixture')chips.push('New '+(c.fixture.label||c.fixture.category));
    const finish=c.kind==='patchRoom'?c.patch.finish:c.kind==='patchSettings'?c.patch.defaultFloorFinish:undefined;
    if(finish)chips.push(finish==='none'?'Unfinished floor':finish==='lvp'?'LVP floor':finish[0].toUpperCase()+finish.slice(1)+' floor');
  }
  return chips.length?chips.slice(0,4):[proposal.changes.length+(proposal.changes.length===1?' change':' changes')];
}
