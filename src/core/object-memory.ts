import {topAttachment} from './physical-memory.js';
import type {Plan} from './plan.js';
import type {Anchor} from './aiSpatial.js';
import {MeasurementEdit} from './measurement.js';
import {perimeter} from './outline-tracking.js';
import {distance} from './photo-measure.js';

// Only compare fresh, closed outlines in the same plan. Correspondence is
// cyclic and direction independent. Never guess between two plausible matches.
type RecordEntry={attachment?:ReturnType<typeof topAttachment>;name:string;points:Anchor[];edited:number[];base?:number};
type Cache={getItem(key:string):string|null;setItem(key:string,value:string):void;removeItem(key:string):void};
function valid(r:RecordEntry){
  return r&&(!r.attachment || (typeof r.attachment.id==='string' &&
    [r.attachment.x,r.attachment.y,r.attachment.yaw].every(Number.isFinite)))&&typeof r.name==='string'&&r.name.length<=28&&Array.isArray(r.points)&&
    r.points.length>=3&&r.points.length<=32&&r.points.every(p=>p&&[p.x,p.y,p.z].every(Number.isFinite))&&
    Array.isArray(r.edited)&&r.edited.length<=r.points.length&&
    r.edited.every(i=>Number.isInteger(i)&&i>=0&&i<r.points.length)&&
    (r.base===undefined||Number.isFinite(r.base));
}
function match(points:Anchor[],prior:Anchor[]){
  const n=points.length;
  if(n!==prior.length)return;
  let found:number[]|undefined;
  for(const step of [1,-1])for(let start=0;start<n;start++){
    const map=prior.map((_,i)=>(start+step*i+n)%n);
    if(map.some((j,i)=>distance(prior[i],points[j])>2))continue;
    if(found)return;
    found=map;
  }
  return found;
}
export class ObjectMemory{
  private key:string;
  private items:RecordEntry[]=[];
  private readonly linked=new WeakMap<MeasurementEdit,RecordEntry>();
  constructor(private cache:Cache|undefined,plan:string,private current?:()=>Plan){
    this.key='bp:outline:v1:'+plan;
    try{
      const records=JSON.parse(cache?.getItem(this.key)??'[]');
      if(Array.isArray(records))this.items=records.filter(valid);
    }catch{ /* Storage unavailable or damaged. */ }
  }
  clear(){
    this.items=[];
    try{this.cache?.removeItem(this.key);}catch{ /* Private browsing. */ }
  }
  private matches(name:string,points:Anchor[]){
    const at=this.current && topAttachment(this.current(),points);
    return this.items.flatMap(item=>{
      if (item.name!==name) return [];
      const old=item.attachment;
      let prior=item.points;
      if (old && at) {
        if (old.id!==at.id) return [];
        const angle=at.yaw-old.yaw;
        const yaw=Math.atan2(Math.sin(2*angle),Math.cos(2*angle))/2;
        const c=Math.cos(yaw),s=Math.sin(yaw);
        prior=item.points.map(p=>({x:at.x+c*(p.x-old.x)-s*(p.y-old.y),
          y:at.y+s*(p.x-old.x)+c*(p.y-old.y),z:p.z}));
      }
      const map=match(points,prior);
      return map?[{item,map,prior}]:[];
    });
  }
  restore(edit:MeasurementEdit){
    const shape=edit.shape,name=shape.subject?.trim().toLowerCase(),points=perimeter(shape);
    if(!points||!name)return false;
    const matches=this.matches(name,points);
    if(matches.length!==1)return false;
    const {item,map,prior}=matches[0];
    this.linked.set(edit,item);
    for(const i of item.edited)edit.move(map[i],prior[i]);
    if(shape.height&&item.base!==undefined){
      const i=shape.height.bottom,p=shape.points[i];
      if(Math.abs(item.base-p.z)<=1)edit.move(i,{...p,z:item.base});
    }
    return true;
  }
  remember(edit:MeasurementEdit){
    const shape=edit.shape,name=shape.subject?.trim().toLowerCase(),points=perimeter(shape);
    if(!points||!name||name.length>28)return;
    const matches=this.matches(name,points);
    if(matches.length>1)return;
    const previous=this.linked.get(edit)??matches[0]?.item;
    if(previous)this.items=this.items.filter(item=>item!==previous);
    const base=shape.height?.bottom;
    this.items.unshift({name,attachment:(this.current && topAttachment(this.current(),points))??previous?.attachment,points:points.map(({x,y,z})=>({x,y,z})),
      edited:points.flatMap((_,i)=>shape.evidence[i]==='adjusted'?[i]:[]),
      base:base!==undefined&&shape.evidence[base]==='adjusted'?shape.points[base].z:undefined});
    this.linked.set(edit,this.items[0]);
    // Only automatically observed, unedited outlines compete for the recent slots.
    let recent=0;
    this.items=this.items.filter(r=>r.edited.length || r.base!==undefined || ++recent<=5);
    try{this.cache?.setItem(this.key,JSON.stringify(this.items));}catch{ /* Keep session memory. */ }
  }
}
