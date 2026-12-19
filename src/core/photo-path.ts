import {distance,probe,span,type Frame,type UV} from './photo-measure.js';
import {rgbCamera} from './quest-photo.js';

export function lenses(f:Frame){
  const q=f.quest;
  if(!q)return [];
  return (q.side?[q.side]:[-1,1]).map(side=>({side,camera:rgbCamera(f,q.viewer,side)}));
}

// Forward projection preserves parallax. Use axial RGB depth for z testing.
// One pass per lens and request, no per-pixel allocations.
export function projectDepth(f:Frame,rgb:Frame,visit:(i:number,u:number,v:number,z:number)=>void){
  const m=f.pose,r=rgb.pose,p=f.projection,k=rgb.projection;
  const dot=(i:number,x:number,y:number,z:number)=>r[i]*x+r[i+1]*y+r[i+2]*z;
  for(let i=0;i<f.mm.length;i++){
    const d=f.mm[i]/1000;
    if(!d||d>=15)continue;
    const a=(2*(i%f.width+.5)/f.width-1+p[8])*d/p[0];
    const b=(1-2*(Math.floor(i/f.width)+.5)/f.height+p[9])*d/p[5];
    const x=m[0]*a+m[4]*b-m[8]*d+m[12]-r[12];
    const y=m[1]*a+m[5]*b-m[9]*d+m[13]-r[13];
    const z=m[2]*a+m[6]*b-m[10]*d+m[14]-r[14];
    const depth=-dot(8,x,y,z);
    if(depth<=.05)continue;
    const u=(1+k[0]*dot(0,x,y,z)/depth-k[8])/2;
    const v=(1-k[5]*dot(4,x,y,z)/depth+k[9])/2;
    if(u>=0&&v>=0&&u<1&&v<1)visit(i,u,v,depth);
  }
}

function correspond(f:Frame,camera:Frame,points:UV[]){
  const hits=points.map(()=>({index:-1,error:Infinity,near:Infinity,far:0}));
  projectDepth(f,camera,(i,u,v,d)=>{
    for(let j=0;j<points.length;j++){
      const dx=points[j][0]-u,dy=(points[j][1]-v)*.75;
      const err=dx*dx+dy*dy;
      if(err>.012**2)continue;
      const h=hits[j];
      h.near=Math.min(h.near,d);h.far=Math.max(h.far,d);
      if(err<h.error){h.error=err;h.index=i;}
    }
  });
  return hits.map(({index,near,far})=>index<0||far-near>Math.max(.08,near*.07)?undefined:
    [(index%f.width+.5)/f.width,(Math.floor(index/f.width)+.5)/f.height] as UV);
}

// Ordered landmarks, with no assumption about orientation, connectivity or
// shape. A failed point breaks its adjacent segments, never bridges a gap.
export function measurePath(f:Frame,points:UV[],view:'photo'|'depth-guide',trace?:unknown[],preview?:(points:(import('./aiSpatial.js').Anchor|null)[],accepted:boolean[])=>void){
  if(!points.length||points.length>16||points.some(p=>p.some(v=>!(v>=0&&v<=1))))throw Error('Use 1–16 normalized points.');
  const quest=view==='photo'&&!f.registered;
  const grids=quest?lenses(f).map(l=>correspond(f,l.camera,points)):[points];
  if(!grids.length)throw Error('No photo projection. Use the depth guide.');
  const samples=grids.map(grid=>grid.map(at=>{
    if(!at)return;
    try{
      const s=probe(f,at);
      if(s.support>=6)return {at,...s};
    }catch{ /* Missing or mixed depth. */ }
  }));
  trace?.push({grids,samples});
  const landmarks=points.map((_,i)=>{
    const a=samples[0][i],b=samples[1]?.[i];
    if(!a||samples.length>1&&(!b||distance(a.point,b.point)>1.5))return null;
    return a;
  });
  const segments=points.slice(1).map((_,i)=>{
    const spans=samples.map(row=>{
      const a=row[i],b=row[i+1];
      if(!a||!b)return;
      return span(a.point,b.point);
    });
    const a=spans[0],b=spans[1];
    if(!a||spans.length>1&&(!b||Math.abs(a.distanceIn-b.distanceIn)>Math.max(.75,.04*a.distanceIn)||
      Math.abs(a.riseIn-b.riseIn)>.75||Math.abs(a.horizontalIn-b.horizontalIn)>.75))return null;
    if(b){
      // Unknown camera side can translate both endpoints together. Only
      // report invariant lengths, never claim either world position.
      const mean=(x:number,y:number)=>Math.round((x+y)*5)/10;
      return {distanceIn:mean(a.distanceIn,b.distanceIn),horizontalIn:mean(a.horizontalIn,b.horizontalIn),
        riseIn:mean(a.riseIn,b.riseIn),lensDifferenceIn:Math.abs(a.distanceIn-b.distanceIn)};
    }
    return a;
  });
  if(preview){
    // Preserve uncertainty in the tool result. A midpoint is only a visual
    // estimate, and never bridges a gap or contradicts a reported span.
    const anchors=points.map((_,i)=>{
      const a=samples[0][i]?.point,b=samples[1]?.[i]?.point;
      if(!a||samples.length>1&&(!b||distance(a,b)>4))return null;
      return b?{x:(a.x+b.x)/2,y:(a.y+b.y)/2,z:(a.z+b.z)/2}:a;
    });
    preview(anchors,segments.map((s,i)=>{
      const a=anchors[i],b=anchors[i+1];
      return !!(a&&b&&s&&Math.abs(distance(a,b)-s.distanceIn)<.5);
    }));
  }
  return {landmarks,segments,projection:quest?'approximate Quest RGB':view,
    scope:'Estimated straight spans between consecutive visible points in inches. Null means missing or ambiguous. Do not bridge gaps or infer hidden dimensions.'};
}
