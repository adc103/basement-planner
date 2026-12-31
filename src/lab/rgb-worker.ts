import { luma, rgbJunction, type RGBJunction } from './rgb-junction.js';
import type { ImageView } from './wall-diagnostics.js';
import type { Point } from './reconstruction/room-map.js';
export interface VisualRequest {at:number;epoch:number;jpeg:Uint8Array;view:ImageView;aim:Point}
export interface VisualResponse {at:number;epoch:number;observation:RGBJunction|null;error?:string}
const canvas=new OffscreenCanvas(640,480);
self.onmessage=async(e:MessageEvent<VisualRequest>)=>{
  const {at,epoch,jpeg,view,aim}=e.data;
  let observation:RGBJunction|null=null,error:string|undefined;
  try{
    const im=await createImageBitmap(new Blob([new Uint8Array(jpeg)],{type:'image/jpeg'}));
    try{
      canvas.width=Math.min(640,im.width);canvas.height=Math.round(canvas.width*im.height/im.width);
      const c=canvas.getContext('2d',{willReadFrequently:true})!;
      c.drawImage(im,0,0,canvas.width,canvas.height);
      observation=rgbJunction(luma(c.getImageData(0,0,canvas.width,canvas.height).data,canvas.width,canvas.height),view,aim);
    }finally{im.close();}
  }catch(e){error=String(e);}
  self.postMessage({at,epoch,observation,error} satisfies VisualResponse);
};
