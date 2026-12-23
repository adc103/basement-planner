import {distance,probe,reconstruct,span,type Frame,type UV} from './photo-measure.js';
import {rgbCamera} from './quest-photo.js';

// The stream does not name its camera. On Quest 3 captures the right one fits
// depth edges and surfaces better, so it is assumed unless the label says left.
export function photoCamera(f:Frame){
  const q=f.quest;
  return q&&rgbCamera(f,q.viewer,q.side||1);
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

// A thin object shares its neighbourhood with whatever is behind it. Take the
// nearest surface that has enough samples around the point, not the mixture.
function foreground(f:Frame,camera:Frame,at:UV){
  const near:{i:number;z:number;err:number}[]=[];
  projectDepth(f,camera,(i,u,v,z)=>{
    const dx=at[0]-u,dy=(at[1]-v)*.75,err=dx*dx+dy*dy;
    if(err<=.012**2)near.push({i,z,err});
  });
  near.sort((a,b)=>a.z-b.z);
  for(let start=0;start+6<=near.length;start++){
    const limit=near[start]!.z+Math.max(.08,near[start]!.z*.07);
    if(near[start+5]!.z>limit)continue;
    const group=near.filter((s,k)=>k>=start&&s.z<=limit);
    const best=group.reduce((a,b)=>b.err<a.err?b:a);
    const uv:UV=[(best.i%f.width+.5)/f.width,(Math.floor(best.i/f.width)+.5)/f.height];
    return {at:uv,point:reconstruct(f,uv,f.mm[best.i]!),support:group.length,foreground:true};
  }
}

// Ordered landmarks, with no assumption about orientation, connectivity or
// shape. A failed point breaks its adjacent segments, never bridges a gap.
export function measurePath(f:Frame,points:UV[],view:'photo'|'depth-guide',trace?:unknown[],preview?:(points:(import('./aiSpatial.js').Anchor|null)[],accepted:boolean[])=>void){
  if(!points.length||points.length>16||points.some(p=>p.some(v=>!(v>=0&&v<=1))))throw Error('Use 1–16 normalized points.');
  const quest=view==='photo'&&!f.registered;
  const camera=quest?photoCamera(f):undefined;
  if(quest&&!camera)throw Error('No photo projection. Use the depth guide.');
  const grid=camera?correspond(f,camera,points):points;
  const samples=grid.map((at,i)=>{
    if(at)try{
      const s=probe(f,at);
      if(s.support>=6)return {at,...s};
    }catch{ /* Missing or mixed depth. */ }
    return foreground(f,camera??f,points[i]!);
  });
  trace?.push({grid,samples});
  const landmarks=points.map((_,i)=>samples[i]??null);
  const segments=points.slice(1).map((_,i)=>{
    const a=samples[i],b=samples[i+1];
    return a&&b?span(a.point,b.point):null;
  });
  if(preview){
    const anchors=landmarks.map(hit=>hit?.point??null);
    preview(anchors,segments.map((s,i)=>{
      const a=anchors[i],b=anchors[i+1];
      return !!(a&&b&&s&&Math.abs(distance(a,b)-s.distanceIn)<.5);
    }));
  }
  return {landmarks,segments,projection:quest?'approximate Quest RGB':view,
    scope:'Estimated straight spans between consecutive visible points in inches. Null means missing or ambiguous. Do not bridge gaps or infer hidden dimensions.'};
}
