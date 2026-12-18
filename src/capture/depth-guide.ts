import type { Frame } from '../core/photo-measure.js';
import { photoJPEG } from './photo-jpeg.js';

// One qualitative image per unregistered shutter. Keep the exact depth
// sample grid, with no crop, rotation, annotation or millimetre payload.
export function paintGuide(f:Frame,pixels:Uint8ClampedArray){
  const {width:w,height:h,mm,projection:p,pose:m}=f;
  for(let y=0,i=0;y<h;y++)for(let x=0;x<w;x++,i++){
    pixels[4*i+3]=255;
    const d=mm[i];
    if(!d||d>=15000)continue;
    const a=(2*(x+.5)/w-1+p[8])/p[0],b=(1-2*(y+.5)/h+p[9])/p[5];
    const elevation=m[13]+(m[1]*a+m[5]*b-m[9])*d/1000;
    const light=55+150/(1+d/1800);
    const edge=(x&&mm[i-1]&&Math.abs(d-mm[i-1])>100)||(y&&mm[i-w]&&Math.abs(d-mm[i-w])>100);
    const tint=Math.min(1,Math.max(0,elevation/1.2));
    pixels[4*i]=edge?255:light*(.4+tint);
    pixels[4*i+1]=edge?255:light;
    pixels[4*i+2]=edge?255:light*(1.2-tint);
  }
}

export async function depthGuide(f:Frame,signal:AbortSignal){
  try{
    const canvas=document.createElement('canvas');
    canvas.width=f.width;canvas.height=f.height;
    const ctx=canvas.getContext('2d');
    if(!ctx)return;
    const image=ctx.createImageData(f.width,f.height);
    paintGuide(f,image.data);
    ctx.putImageData(image,0,0);
    return await photoJPEG(canvas,signal,.9);
  }catch{signal.throwIfAborted();return;}
}
