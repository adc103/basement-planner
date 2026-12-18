import { distance,probe,project,type Frame } from '../core/photo-measure.js';
import type { Anchor } from '../core/aiSpatial.js';

// An unsigned integer with a reported scale of one has only whole-meter
// precision. Never guess its units. Test millimeter encoding against an
// independent tracked surface, and reject missing, noisy or mismatched data.
export function decodePixels(f:Frame,rgba:Uint8Array,checkUnits:boolean,pointer?:Anchor){
  let count=0,rawCount=0,low=65535,high=0;
  for(let i=0;i<f.mm.length;i++){
    const k=i*4,raw=rgba[k+2]+256*rgba[k+3];
    if(raw&&raw!==65535){rawCount++;low=Math.min(low,raw);high=Math.max(high,raw);}
    const mm=checkUnits?raw:rgba[k]+256*rgba[k+1];
    if(mm>0&&mm<15000&&(!checkUnits||mm>=100)){f.mm[i]=mm;count++;}
    else f.mm[i]=0;
  }
  const rawRange=rawCount?low+'–'+high:'empty';
  if(!checkUnits)return {rawRange,count,units:'reported'};
  if(pointer&&count){
    const at=project(f,pointer);
    if(at)try{
      const sample=probe(f,at),error=distance(sample.point,pointer);
      if(sample.support>=5&&error<2)return {rawRange,count,units:'mm checked by pointer'};
    }catch{ /* missing or mixed neighborhood */ }
  }
  f.mm.fill(0);
  return {rawRange,count:0,units:'unverified'};
}
