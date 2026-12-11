import { expect,it } from 'vitest';
import { copyArtifactProposal,artifactChips } from '../src/core/chat-artifacts';
import { applyProposal,ProposalReview,ProposalSchema } from '../src/core/proposal';
import { createEmptyPlan } from '../src/core/plan';
import type { AIViewer } from '../src/core/aiContext';
it('re-previews snapshots and copies custom furniture without changing the original',()=>{
 const base=createEmptyPlan(),snapshot=ProposalSchema.parse({summary:'Custom chair',changes:[
 {kind:'defineModel',id:'chair-model',model:{kind:'script',bounds:[20,20,34],code:'add(new THREE.BoxGeometry(20,20,34))'}},
 {kind:'placeFixture',fixture:{id:'chair',assetId:'chair-model',category:'chair',label:'Chair',kind:'new',shape:'box',x:20,y:20,z:0,width:20,depth:20,height:34,attachment:{kind:'floor'}}}
 ]});
 const original=structuredClone(snapshot),review=new ProposalReview();review.propose(base,snapshot);review.discard();review.propose(base,snapshot);
 expect(review.previewPlan?.fixtures[0].id).toBe('chair');expect(artifactChips(snapshot)).toEqual(['New Chair']);
 const after=applyProposal(base,snapshot),copy=copyArtifactProposal(after,snapshot,{inFrontPoint:[80,80],facingViewerYaw:1} as AIViewer)!;
 const result=applyProposal(after,copy);expect(result.fixtures).toHaveLength(2);expect(result.fixtures[1]).toMatchObject({x:80,y:80,yaw:1});expect(result.fixtures[1].id).not.toBe('chair');expect(snapshot).toEqual(original);
});
