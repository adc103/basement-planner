import { worldToPlan, type PlanTransform } from '../core/alignment.js';
import { INCH_M } from '../core/units.js';
import type { Anchor } from '../core/aiSpatial.js';

// Camera-only physical hits. Keep storage fixed and never keep points
// across camera sessions, tracking realignments or stale observations.
export class RecentHits {
  private readonly samples=new Float64Array(32*4);
  private epoch=-1;
  private count=0;
  private next=0;
  private last=-Infinity;
  clear(){
    this.count=this.next=0;
    this.last=-Infinity;
  }
  add(p:{x:number;y:number;z:number},epoch:number,now:number){
    if(epoch!==this.epoch){this.clear();this.epoch=epoch;}
    if(now-this.last<50||!Number.isFinite(p.x+p.y+p.z))return;
    this.last=now;
    const a=this.samples,i=this.next;
    a[i]=now;a[i+1]=p.x;a[i+2]=p.y;a[i+3]=p.z;
    this.next=(i+4)%a.length;
    this.count=Math.min(this.count+1,a.length/4);
  }
  snapshot(t:PlanTransform,epoch:number,now:number){
    const hits:Anchor[]=[],a=this.samples;
    if(epoch!==this.epoch)return hits;
    for(let k=0;k<this.count;k++){
      const i=(this.next+a.length-4*(k+1))%a.length;
      if(now-a[i]>1600)break;
      const q=worldToPlan(t,{x:a[i+1],z:a[i+3]}),z=a[i+2]/INCH_M;
      if(!hits.some(h=>Math.hypot(h.x-q.x,h.y-q.y,h.z-z)<2.5))hits.push({...q,z});
    }
    return hits;
  }
}
