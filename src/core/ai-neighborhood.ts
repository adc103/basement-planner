import { elementAnchor, type Anchor } from './aiSpatial.js';
import { obstacles } from './ai-guides.js';
import { validSubject } from './ai-followup.js';
import type { AIViewer, AIDetectedObject } from './aiContext.js';
import type { SpatialMark } from './marks.js';
import type { Plan } from './plan.js';
import { dist, distToSegment, intersectLines, projectOnSegment, sub, type Vec2 } from './geom2d.js';
import { pointInPolygon } from './poly.js';
import { coveredByHiddenRegion } from './hidden-regions.js';

type Context = {
  viewer?: Pick<AIViewer,'forward'|'right'> & Partial<Pick<AIViewer,'position'|'lookingAt'>> | null;
  marks: readonly SpatialMark[];
  detectedObjects?: readonly AIDetectedObject[];
};
type Ref = {kind:string; id?:string};
const round=(n:number)=>Math.round(n*100)/100;

export function locateSpatialReference(plan:Plan, ctx:Context, ref:Ref):Anchor {
  const {kind,id}=ref;
  if (kind==='viewer' || kind==='gaze') {
    const p=kind==='viewer'?ctx.viewer?.position:ctx.viewer?.lookingAt?.point;
    if (p && !id) return {x:p[0],y:p[1],z:p[2]};
  } else if (kind==='scan' && id) {
    const object=ctx.detectedObjects?.find(o=>o.id===id);
    if (object) return {x:object.center[0],y:object.center[1],z:object.topIn??object.center[2]+object.size[2]/2};
  } else if (kind==='mark') {
    const m=ctx.marks.find(m=>m.id===id);
    if (m?.kind==='point') return {x:m.x,y:m.y,z:m.z};
  } else if (id) {
    const wall=kind==='cutout' ? plan.cutouts.find(c=>c.id===id)?.wallId : undefined;
    if (kind==='room' || validSubject(plan,wall?{kind:'wall',id:wall}:{kind,id})) {
      const p=elementAnchor(plan,kind,id);
      if (p) return p;
    }
  }
  throw Error('Unavailable reference. Use viewer or gaze without an ID, or an active element or point mark with its ID.');
}

// Query the visible design at one elevation, only on a model tool call.
// Distances to a footprint are deliberately separate from anchor distances.
export function inspectSpace(plan:Plan, ctx:Context, query:{from:Ref;to?:Ref;heightIn?:number}) {
  const a=locateSpatialReference(plan,ctx,query.from), b=query.to && locateSpatialReference(plan,ctx,query.to);
  const heightIn=query.heightIn ?? 30;
  const relative=(p:Vec2)=>{
    const d=sub(p,a);
    const component=(axis:number[])=>round(d.x*axis[0]+d.y*axis[1]);
    return {horizontalIn:round(dist(a,p)), ...ctx.viewer && {
      rightIn:component(ctx.viewer.right),forwardIn:component(ctx.viewer.forward)}};
  };
  type Nearby = ReturnType<typeof relative> & {kind:string;id:string;name:string;origin:string};
  const nearby=new Map<string,Nearby>();
  const crossed=new Map<string,{kind:string;id:string}>();
  const fixtureKinds=new Map(plan.fixtures.map(f=>[f.id,f.kind]));
  const wallKinds=new Map(plan.walls.map(w=>[w.id,w.kind]));
  for (const {kind,id,name,poly} of obstacles(plan,heightIn,heightIn)) {
    const key=kind+':'+id;
    let closest:Vec2=pointInPolygon(a,poly)?a:poly[0];
    let intersects=!!b && (closest===a || pointInPolygon(b,poly));
    for (let i=0;i<poly.length;i++) {
      const u=poly[i],v=poly[(i+1)%poly.length];
      const q=projectOnSegment(a,u,v).point;
      if (dist(a,q)<dist(a,closest)) closest=q;
      if (b && !intersects) {
        const p=intersectLines({p:a,d:sub(b,a)},{p:u,d:sub(v,u)});
        intersects=!!p && distToSegment(p,a,b)<1e-6 && distToSegment(p,u,v)<1e-6 ||
          Math.min(distToSegment(u,a,b),distToSegment(v,a,b),distToSegment(a,u,v),distToSegment(b,u,v))<1e-6;
      }
    }
    if (intersects) crossed.set(key,{kind,id});
    const origin=(kind==='wall'?wallKinds:fixtureKinds).get(id)==='new'?'planned':'existing';
    if ((nearby.get(key)?.horizontalIn ?? Infinity)>round(dist(a,closest)))
      nearby.set(key,{kind,id,name,origin,...relative(closest)});
  }
  const byDistance=(u:{horizontalIn:number},v:{horizontalIn:number})=>u.horizontalIn-v.horizontalIn;
  const scanCenters=(ctx.detectedObjects ?? []).map(({center,size,label,id,footprint,source,floorId,topIn})=>({
    id,label,source,floorId,
    ...(topIn!=null && {topIn:round(topIn)}),
    ...(footprint && {footprintGapIn:pointInPolygon(a,footprint)?0:
      round(Math.min(...footprint.map((p,i)=>distToSegment(a,p,footprint[(i+1)%footprint.length]))))}),...relative({x:center[0],y:center[1]}),
    hiddenInDesign:plan.hiddenRegions.some(r=>coveredByHiddenRegion(r,center,size,footprint)),
  })).sort(byDistance).slice(0,5);
  return {
    from:a, heightIn, nearestPlanFootprints:[...nearby.values()].sort(byDistance).slice(0,8),
    scanCenters,
    ...(b && {to:b,anchorSpan:{...relative(b),riseIn:round(b.z-a.z),straightIn:round(Math.hypot(dist(a,b),b.z-a.z))},
      planSliceTouches:[...crossed.values()].slice(0,12),totalTouches:crossed.size}),
    scope:'Offsets from source in current viewer axes. Plan slice includes endpoints. Hidden objects and demolished walls may remain physically. No path or clearance guarantee.'
  };
}
