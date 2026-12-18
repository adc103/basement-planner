import { worldToPlan, type PlanTransform } from '../core/alignment.js';
import { INCH_M } from '../core/units.js';
import type { Anchor } from '../core/aiSpatial.js';

const MAX_AGE_MS=5000;
const SPACING=2.5*INCH_M;

// Camera-only physical hits. Keep storage fixed and never keep points
// across camera sessions, tracking realignments or stale observations.
export class RecentHits {
  private readonly samples=new Float64Array(32*4);
  private epoch=-1;
  private count=0;
  private last=-Infinity;
  clear(){
    this.count=0;
    this.last=-Infinity;
  }
  add(p:{x:number;y:number;z:number},epoch:number,now:number){
    if(epoch!==this.epoch){this.clear();this.epoch=epoch;}
    if(now-this.last<50||!Number.isFinite(p.x+p.y+p.z))return;
    this.last=now;
    // Refresh an existing location in place. Holding the shutter steady
    // must not evict the earlier sweep with repeated identical samples.
    const a=this.samples;
    let i=-1,oldest=0;
    for(let j=0;j<this.count*4;j+=4){
      if(a[j]<a[oldest])oldest=j;
      const dx=p.x-a[j+1],dy=p.y-a[j+2],dz=p.z-a[j+3];
      if(now-a[j]<=MAX_AGE_MS&&dx*dx+dy*dy+dz*dz<SPACING*SPACING){
        i=j;
        break;
      }
    }
    if(i<0)i=this.count*4<a.length?this.count++*4:oldest;
    a[i]=now;a[i+1]=p.x;a[i+2]=p.y;a[i+3]=p.z;
  }
  snapshot(t:PlanTransform,epoch:number,now:number){
    const hits:Anchor[]=[],a=this.samples;
    if(epoch!==this.epoch)return hits;
    for(let k=0;k<this.count;k++){
      const i=4*k;
      if(now-a[i]>MAX_AGE_MS)continue;
      const q=worldToPlan(t,{x:a[i+1],z:a[i+3]}),z=a[i+2]/INCH_M;
      if(!hits.some(h=>Math.hypot(h.x-q.x,h.y-q.y,h.z-z)<2.5))hits.push({...q,z});
    }
    return hits;
  }
}
