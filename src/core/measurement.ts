import type {Anchor} from './aiSpatial.js';
import {distance,span} from './photo-measure.js';

export type Evidence='depth'|'fitted'|'adjusted';
export type Measurement={
  subject?:string;
  bounds?:boolean;
  points:Anchor[]; edges:[number,number][]; evidence:Evidence[];
  height?:{top:number;bottom:number};
};

export function measurementPath(input:readonly (Anchor|null)[],closed=false,kind:Evidence='depth',base?:number,top=0,accepted?:boolean[]):Measurement|undefined{
  if(input.length<2||input.length>16)return;
  const points:Anchor[]=[],edges:[number,number][]=[],evidence:Evidence[]=[];
  const indices=input.map((p,i)=>{
    const prev=input[i-1]&&accepted?.[i-1]!==false,next=input[i+1]&&accepted?.[i]!==false;
    if(!p||!Number.isFinite(p.x+p.y+p.z)||(!prev&&!next&&!closed))return -1;
    evidence.push(kind);
    return points.push({x:p.x,y:p.y,z:p.z})-1;
  });
  for(let i=0;i<input.length-(closed?0:1);i++){
    const a=indices[i],b=indices[(i+1)%input.length];
    if(accepted?.[i]!==false&&a>=0&&b>=0&&distance(points[a],points[b])>.1)edges.push([a,b]);
  }
  if(!edges.length)return;
  const result:Measurement={points,edges,evidence};
  if(base!==undefined&&Number.isFinite(base)&&closed&&points.length===input.length){
    const bottom=points.length;
    points.push({...points[top],z:base});evidence.push('fitted');
    edges.push([top,bottom]);result.height={top,bottom};
  }
  return result;
}

// A single vertex belongs to both adjoining spans. Height is a vertical
// projection of a support observation, never a diagonal to the floor.
export class MeasurementEdit{
  recognized=false;
  refined=false;
  private history:{i:number;old:Anchor;source:Evidence}[]=[];
  constructor(readonly shape:Measurement){}
  get changed(){return this.history.length>0;}
  move(i:number,p:Anchor){
    const {points,evidence,edges,height:h}=this.shape;
    const old=points[i];
    if(!old||!Number.isFinite(p.x+p.y+p.z))return false;
    const next=h?.bottom===i?{...old,z:p.z}:{x:p.x,y:p.y,z:p.z};
    if(h&&((i===h.top?next.z:points[h.top].z)-(i===h.bottom?next.z:points[h.bottom].z)<.1))return false;
    if(distance(old,next)<.01||edges.some(([a,b])=>(i===a||i===b)&&distance(next,points[i===a?b:a])<.1))return false;
    this.history.push({i,old,source:evidence[i]});
    if(this.history.length>32)this.history.shift();
    points[i]=next;evidence[i]='adjusted';
    if(h?.top===i)points[h.bottom]={...next,z:points[h.bottom].z};
    return true;
  }
  undo(){
    const last=this.history.pop();if(!last)return;
    const {points,evidence,height:h}=this.shape;
    points[last.i]=last.old;evidence[last.i]=last.source;
    if(h?.top===last.i)points[h.bottom]={...last.old,z:points[h.bottom].z};
  }
  context(){
    const {points,edges,evidence,height}=this.shape;
    return {bounds:this.shape.bounds,subject:this.shape.subject,recognized:this.recognized,refined:this.refined,points:points.map(p=>({...p})),evidence:evidence.slice(),edges:edges.map(([a,b])=>{
      const {distanceIn,riseIn,horizontalIn}=span(points[a],points[b]);
      return {a,b,distanceIn,riseIn,horizontalIn};
    }),heightIn:height?Math.round(100*(points[height.top].z-points[height.bottom].z))/100:undefined};
  }
}
