import {project, probe, type Frame} from './photo-measure.js';
import {worldToPlan} from './alignment.js';
import type {Anchor} from './aiSpatial.js';
import {INCH_M} from './units.js';

export type PressHit={
  atMs:number;epoch:number;point:Anchor;worldM:number[];normal:number[];
  pressDepth?:ReturnType<typeof compareDepth>;
};
export function cameraOrigin(f:Frame):Anchor{
  return {...worldToPlan(f.transform,{x:f.pose[12],z:f.pose[14]}),z:f.pose[13]/INCH_M};
}
const vector=(a:Anchor,b:Anchor)=>[a.x-b.x,a.y-b.y,a.z-b.z];
const dot=(a:number[],b:number[])=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
const cross=(a:number[],b:number[])=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
const sub=(a:number[],b:number[])=>a.map((v,i)=>v-b[i]);

// Positive signed gaps are farther from the observer than the pressed hit.
// Keep the center texel even when the neighborhood is unstable or mixed.
export function compareDepth(hit:PressHit,f?:Frame){
  if(!f)return {status:'depth unavailable'};
  if(hit.epoch!==f.epoch)return {status:'alignment changed'};
  const uv=project(f,hit.point);
  if(!uv)return {status:'outside depth view'};
  const x=Math.min(f.width-1,Math.floor(uv[0]*f.width)),y=Math.min(f.height-1,Math.floor(uv[1]*f.height));
  const ray=vector(hit.point,cameraOrigin(f)),range=Math.hypot(...ray);
  const {theta}=f.transform,c=Math.cos(theta),s=Math.sin(theta);
  const axialMm=-dot([c*ray[0]-s*ray[1],ray[2],s*ray[0]+c*ray[1]],f.pose.slice(8,11))*25.4;
  const mm=f.mm[y*f.width+x],patchMm:number[][]=[];
  for(let j=-1;j<=1;j++)for(let i=-1;i<=1;i++){
    if(x+i>=0&&x+i<f.width&&y+j>=0&&y+j<f.height)patchMm.push([i,j,f.mm[(y+j)*f.width+x+i]]);
  }
  const raw={atMs:f.time,uv,cell:[x,y],patchMm,expectedAxialMm:axialMm,centerMm:mm,
    centerGapMm:mm?mm-axialMm:undefined,rangeIn:range,pose:f.pose,projection:f.projection,
    transform:f.transform,width:f.width,height:f.height};
  try{
    const sample=probe(f,uv),error=vector(sample.point,hit.point);
    return {...raw,status:'sampled',sample,errorIn:Math.hypot(...error),signedIn:dot(error,ray)/range};
  }catch{return {...raw,status:'missing or mixed'};}
}

// Only compare a hit inside a closed, planar quad. An infinite plane can
// agree with a pointer that actually hit an unrelated part of the room.
export function faceGapIn(hit:Anchor,eye:Anchor,points:number[][],edges:number[][]){
  if(points.length!==4||edges.length!==4||!edges.every(([a,b],i)=>a===i&&b===(i+1)%4))return;
  const p=[hit.x,hit.y,hit.z],v=vector(hit,eye),len=Math.hypot(...v);
  const n=cross(sub(points[1],points[0]),sub(points[3],points[0])),area=Math.hypot(...n);
  if(area<1||!len||Math.abs(dot(v,n))<.15*area*len||Math.abs(dot(sub(points[2],points[0]),n))>.1*area)return;
  const f=dot(sub(points[0],p),n)/dot(v,n);
  if(f<=-1)return;
  const x=p.map((a,i)=>a+v[i]*f);
  if(edges.some(([a,b])=>dot(cross(sub(points[b],points[a]),sub(x,points[a])),n)<-1e-8))return;
  return len*f;
}
