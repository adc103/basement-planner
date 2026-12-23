import { checkRowOrder,flipRows,verifyDepth,type ScannedPlanes,type Verification } from './depth-validation.js';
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

// A WebGL depth-component texture is sampled with a floating-point
// sampler. Its normalized window depth requires the matching clip planes.
// Accept a conversion only if independently corroborated by the pointer or room scan.
export function decodeDepthComponent(f:Frame,rgba:Uint8Array,near:number,far:number,pointer?:Anchor,planes:ScannedPlanes=[],hits:readonly Anchor[]=[]){
  let lo=65535,hi=0,count=0;
  const valid=near>0&&far>near;
  const factor=1/65535;
  for(let i=0;i<f.mm.length;i++){
    const k=i*4,raw=rgba[k+2]+256*rgba[k+3];
    f.mm[i]=0;
    if(!raw||raw===65535)continue;
    lo=Math.min(lo,raw);hi=Math.max(hi,raw);
    if(!valid)continue;
    const d=1/((1-raw*factor)/near+raw*factor/far);
    if(d>=.1&&d<15){f.mm[i]=Math.round(1000*d);count++;}
  }
  const rawRange=hi?lo+'–'+hi:'empty';
  const verification=verifyDepth(f,pointer,planes,count,hits);
  const verified=(v:Verification)=>v.reason==='pointer'||v.reason==='recent physical hits'||v.reason==='scanned surfaces';
  // Near the image center the two row orders can agree at the pointer
  // even when the rest of the room is upside down.
  if(count&&pointer&&(verification.reason==='pointer mismatch'||verification.reason==='pointer')){
    const corrected=checkRowOrder(f,pointer,verification,hits);
    if(corrected)return {rawRange,count,units:'projection checked by '+corrected.reason,verification:corrected};
  }
  if(verified(verification))return {rawRange,count,units:'projection checked by '+verification.reason,verification};
  // Without a usable pointer (hand tracking, or nothing under the ray) the
  // other row order still has to be tried, against the same scan evidence.
  if(count){
    const flipped=flipRows(f);
    const other=verifyDepth({...f,mm:flipped},undefined,planes,count,hits);
    if(verified(other)){
      f.mm.set(flipped);
      other.orientation='reversed rows accepted';
      return {rawRange,count,units:'projection checked by '+other.reason+', rows reversed',verification:other};
    }
  }
  // A normalized window depth uses the packed channel. Do not mistake
  // that same normalized value in the other channel for metric distance.
  if(hi>0){
    f.mm.fill(0);
    return {rawRange,count:0,units:'unverified depth component',verification};
  }
  // Some providers return linear meters in a floating texture instead.
  count=0;
  for(let i=0;i<f.mm.length;i++){
    const mm=rgba[i*4]+256*rgba[i*4+1];
    // A cleared depth texture (1.0) packs as 65535 and 1000 mm.
    // It cannot establish a one-meter surface, even with a nearby hit.
    const saturated=rgba[i*4+2]===255&&rgba[i*4+3]===255;
    f.mm[i]=mm>=100&&mm<15000&&!(saturated&&mm===1000)?mm:0;
    if(f.mm[i])count++;
  }
  const linear=verifyDepth(f,pointer,planes,count,hits);
  if(verified(linear))return {rawRange,count,units:'meters checked by '+linear.reason,verification:linear};
  f.mm.fill(0);
  return {rawRange,count:0,units:'unverified depth component',verification:linear};
}
