import { HiddenRegionSchema,newId,type Fixture,type HiddenRegion,type Plan } from './plan.js';
import { fixtureTop } from './fixtures.js';
import { worldToPlan,type PlanTransform } from './alignment.js';
import type { Ray3 } from './pick.js';
import { INCH_M } from './units.js';

export function regionForFixture(plan:Plan,fixture:Fixture):HiddenRegion|undefined{
 if(fixture.shape!=='box'||fixture.kind!=='real')return;
 return HiddenRegionSchema.parse({id:newId('hide'),label:fixture.label||fixture.category,x:fixture.x,y:fixture.y,z:fixture.z,width:fixture.width,depth:fixture.depth,height:fixtureTop(plan,fixture)-fixture.z,yaw:fixture.yaw,fixtureId:fixture.id});
}
export function containsRegionPoint(r:HiddenRegion,x:number,y:number,z:number,pad=0):boolean{
 const dx=x-r.x,dy=y-r.y,c=Math.cos(r.yaw),s=Math.sin(r.yaw);
 return Math.abs(dx*c+dy*s)<=r.width/2+pad&&Math.abs(-dx*s+dy*c)<=r.depth/2+pad&&z>=r.z-pad&&z<=r.z+r.height+pad;
}
export function coveredByHiddenRegion(r:HiddenRegion,center:readonly number[],size:readonly number[]):boolean{
 for(const sx of [-1,1])for(const sy of [-1,1]){
  const dx=center[0]+sx*size[0]/2,dy=center[1]+sy*size[1]/2;
  if(!containsRegionPoint(r,dx,dy,r.z,1))return false;
 }
 return true;
}
/** Ray-box slab intersection, in plan inches; distance returned in world metres. */
export function pickHiddenRegion(plan:Plan,t:PlanTransform,ray:Ray3,maxDistance=15):{region:HiddenRegion;distance:number}|null{
 const o=worldToPlan(t,ray.origin),f=worldToPlan(t,{x:ray.origin.x+ray.dir.x,z:ray.origin.z+ray.dir.z});
 const dx=f.x-o.x,dy=f.y-o.y;let best:ReturnType<typeof pickHiddenRegion>=null;
 for(const r of plan.hiddenRegions){
  const c=Math.cos(r.yaw),s=Math.sin(r.yaw),x=o.x-r.x,y=o.y-r.y;
  const a=[x*c+y*s,-x*s+y*c,ray.origin.y/INCH_M-r.z],d=[dx*c+dy*s,-dx*s+dy*c,ray.dir.y/INCH_M];
  const low=[-r.width/2,-r.depth/2,0],high=[r.width/2,r.depth/2,r.height];let near=0,far=best?.distance??maxDistance;
  for(let k=0;k<3;k++){if(Math.abs(d[k])<1e-9){if(a[k]<low[k]||a[k]>high[k]){near=Infinity;break;}continue;}const u=(low[k]-a[k])/d[k],v=(high[k]-a[k])/d[k];near=Math.max(near,Math.min(u,v));far=Math.min(far,Math.max(u,v));}
  if(near<=far)best={region:r,distance:near};
 }
 return best;
}
export function hiddenBoundsSignature(r:HiddenRegion):string{return [r.x,r.y,r.z,r.width,r.depth,r.height,r.yaw].join('|');}
