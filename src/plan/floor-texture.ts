import { CanvasTexture, RepeatWrapping } from '@iwsdk/core';
import type { Finish } from '../core/plan.js';

export const FLOOR_TEXTURE_FINISHES = ['lvp','tile','carpet','concrete','epoxy'] as const satisfies readonly Finish[];

/** Near-white detail modulates the existing finish color, not a new palette.
 * One repeat is about 24 inches in plan coordinates. */
export function floorTexture(finish:Exclude<Finish,'none'>,doc:Document=document):CanvasTexture|null {
  const canvas=doc.createElement('canvas');
  canvas.width=canvas.height=32;
  const ctx=canvas.getContext('2d');
  if(!ctx)return null;
  const image=ctx.createImageData(32,32);
  for(let y=0;y<32;y++)for(let x=0;x<32;x++){
    const noise=((x*97+y*57+x*y*23)%29)/29;
    const shade=finish==='lvp' ? (y%8===0 || (x+(Math.floor(y/8)%2)*16)%32===0 ? 228 : 247+5*Math.sin(y*1.6+.7*Math.sin(x*.2))+3*noise)
      : finish==='tile' ? (x===0||y===0?225:250+4*noise)
      : finish==='carpet' ? 242+12*noise : finish==='concrete' ? 245+9*noise : 250+5*noise;
    const i=(y*32+x)*4;
    image.data[i]=image.data[i+1]=image.data[i+2]=shade;
    image.data[i+3]=255;
  }
  ctx.putImageData(image,0,0);
  const map=new CanvasTexture(canvas);
  map.wrapS=map.wrapT=RepeatWrapping;
  return map;
}
