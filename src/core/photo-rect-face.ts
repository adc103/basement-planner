import {photoCamera,projectDepth} from './photo-path.js';
import {inside,validateOutline} from './photo-surface.js';
import {distance,project,reconstruct,type Frame,type UV} from './photo-measure.js';
import type {Anchor} from './aiSpatial.js';

// A flat rectangle's four image corners fix its shape and tilt from the camera
// optics alone. Depth only has to say how far away it is, which survives the
// noisy returns of a dark screen or glass that defeat a plane fit.
type V=[number,number,number];
const sub=(a:V,b:V):V=>[a[0]-b[0],a[1]-b[1],a[2]-b[2]];
const dot=(a:V,b:V)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
const cross=(a:V,b:V):V=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];

function solve(f:Frame,camera:Frame,quad:UV[]){
  const p=camera.projection;
  const ray=([u,v]:UV):V=>[(2*u-1+p[8])/p[0],(1-2*v+p[9])/p[5],1];
  const r=quad.map(ray) as [V,V,V,V];
  // Corner distances t that close a parallelogram, with t0=1:
  // t1*r1 - t2*r2 + t3*r3 = r0.
  const det=dot(r[1],cross(r[2],r[3]));
  if(Math.abs(det)<1e-12)return;
  const t=[1,dot(r[0],cross(r[2],r[3]))/det,-dot(r[1],cross(r[0],r[3]))/det,dot(r[1],cross(r[2],r[0]))/det];
  if(t.some(x=>!(x>.2&&x<5)))return;
  const shape=r.map((v,i)=>[v[0]*t[i],v[1]*t[i],v[2]*t[i]] as V);
  const across=sub(shape[1]!,shape[0]!),down=sub(shape[3]!,shape[0]!);
  const corner=Math.acos(dot(across,down)/Math.sqrt(dot(across,across)*dot(down,down)))*180/Math.PI;
  if(!(Math.abs(corner-90)<=7))return;
  const n=cross(across,down),offset=dot(n,shape[0]!);
  // Each depth sample inside the outline votes for the distance.
  const votes:number[]=[];
  projectDepth(f,camera,(_,u,v,d)=>{
    if(!inside(quad,u,v))return;
    const vote=dot(n,ray([u,v]))*d/offset;
    if(vote>0)votes.push(vote);
  });
  if(votes.length<40)return;
  votes.sort((a,b)=>a-b);
  const scale=votes[votes.length>>1]!;
  const agreement=votes.filter(x=>Math.abs(x/scale-1)<.06).length/votes.length;
  if(agreement<.5)return;
  const points:Anchor[]=quad.map((uv,i)=>reconstruct(camera,uv,t[i]!*scale*1000));
  return {points,corner,agreement};
}

export function measureRectFace(f:Frame,outline:UV[],view:'photo'|'depth-guide',trace?:unknown[]){
  validateOutline(outline);
  if(outline.length!==4)throw Error('A rectangle needs four corners.');
  const camera=view==='photo'&&!f.registered?photoCamera(f):f;
  const found=camera&&solve(f,camera,outline);
  trace?.push({rectFit:found});
  if(!found)throw Error('These four corners do not form a rectangle with usable depth.');
  const sides=found.points.map((p,i)=>distance(p,found.points[(i+1)%4]!));
  const placed=found.points.every(p=>!!project(f,p));
  return {points:placed?found.points:[],placement:placed?'supported' as const:'size only' as const,
    sideSpansIn:sides.map(s=>Math.round(s*10)/10),
    scope:'Estimate assuming a flat rectangle: shape from the four photo corners, distance from depth. Including last to first. No thickness inferred.'};
}
