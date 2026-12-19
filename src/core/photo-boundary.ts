import type {Anchor} from './aiSpatial.js';
import {project,reconstruct,type Frame} from './photo-measure.js';

// Compare each candidate perimeter to independent sensor samples. The inner
// sample must be on the top and the outer sample visibly below it. Holes,
// occluders and off-screen pixels supply no evidence for either camera.
export function boundaryEvidence(f:Frame,points:Anchor[]){
  let area=0;
  for(let i=0;i<points.length;i++){
    const a=points[i],b=points[(i+1)%points.length];
    area+=a.x*b.y-a.y*b.x;
  }
  const winding=Math.sign(area);
  function elevation(x:number,y:number,z:number){
    const uv=project(f,{x,y,z});
    if(!uv)return;
    const u=Math.floor(uv[0]*f.width),v=Math.floor(uv[1]*f.height);
    if(u>=f.width||v>=f.height)return;
    const mm=f.mm[v*f.width+u];
    if(!mm||mm>=15000)return;
    return reconstruct(f,[(u+.5)/f.width,(v+.5)/f.height],mm).z-z;
  }
  let total=0,covered=0,xx=0,xy=0,yy=0;
  const scores:number[]=[];
  for(let i=0;i<points.length;i++){
    const a=points[i],b=points[(i+1)%points.length];
    const dx=b.x-a.x,dy=b.y-a.y,len=Math.hypot(dx,dy);
    let hits=0;
    if(len>=4){
      const nx=winding*dy/len,ny=-winding*dx/len;
      for(let j=1;j<=9;j++){
        const x=a.x+dx*j/10,y=a.y+dy*j/10;
        for(const r of [.6,1.1,1.6]){
          const inside=elevation(x-r*nx,y-r*ny,a.z);
          if(inside===undefined||Math.abs(inside)>1.1)continue;
          const outside=elevation(x+r*nx,y+r*ny,a.z);
          if(outside!==undefined&&outside< -1.4)hits++;
        }
      }
      if(hits>=9){
        covered++;
        xx+=nx*nx;xy+=nx*ny;yy+=ny*ny;
      }
    }
    scores.push(hits);total+=hits;
  }
  return {scores,total,distributed:covered>=3&&xx*yy-xy*xy>.5};
}

export function resolveBoundary(f:Frame,a:Anchor[],b:Anchor[],trace?:unknown[]){
  const left=boundaryEvidence(f,a),right=boundaryEvidence(f,b);
  trace?.push({left,right});
  const [best,other]=left.total>right.total?[left,right]:[right,left];
  if(!best.distributed||best.total-other.total<Math.max(9,best.total*.2)||
    best.scores.filter((score,i)=>score>=other.scores[i]+3).length<2)return;
  return best===left?0:1;
}
