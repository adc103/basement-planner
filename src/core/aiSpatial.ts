import type { Plan } from './plan.js';
import { cutoutBounds, wallEnds, wallLength } from './ops.js';
import { fixtureFootprint, fixtureTop } from './fixtures.js';
export type Anchor = {x:number;y:number;z:number};

/** In plan inches; independent of the runtime, scene and alignment. */
export function elementAnchor(plan:Plan,kind:string,id:string):Anchor|undefined {
  if(kind==='hidden-region'){const r=plan.hiddenRegions.find(r=>r.id===id);return r?{x:r.x,y:r.y,z:r.z+r.height}:undefined;}
  if(kind==='room'){
    const r=plan.rooms.find(x=>x.id===id);return r?{...r.seed,z:0}:undefined;
  }
  if(kind==='fixture'||kind==='pin'||kind==='soffit'){
    const f=plan.fixtures.find(x=>x.id===id);if(!f)return;
    const poly=fixtureFootprint(plan,f);
    return {x:poly.length?poly.reduce((a,p)=>a+p.x,0)/poly.length:f.x,y:poly.length?poly.reduce((a,p)=>a+p.y,0)/poly.length:f.y,z:fixtureTop(plan,f)};
  }
  const door=kind==='door'?plan.openings.find(x=>x.id===id):undefined;
  const cut=kind==='cutout'?plan.cutouts.find(x=>x.id===id):undefined;
  const w=plan.walls.find(x=>x.id===(door?.wallId??cut?.wallId??id));
  if(!w||kind==='door'&&!door||kind==='cutout'&&!cut)return;
  const bounds=cut?cutoutBounds(cut):undefined;
  const len=wallLength(plan,w)||1,ends=wallEnds(plan,w);
  const u=door?door.offset:bounds?bounds.u+bounds.width/2:len/2;
  return {x:ends.a.x+(ends.b.x-ends.a.x)*u/len,y:ends.a.y+(ends.b.y-ends.a.y)*u/len,z:door?door.sill+door.height:bounds?bounds.v+bounds.height:w.height/2};
}
