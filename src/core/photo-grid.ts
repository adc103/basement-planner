// Headset depth laid over the photo, written out as numbers a model can read.
import {photoCamera,projectDepth} from './photo-path.js';
import type {Frame} from './photo-measure.js';
import {INCH_M} from './units.js';

export const FULL_W=192,FULL_H=144;
const MAX_CELLS=6000;
export type PhotoDepth={camera:Frame;metres:Float32Array;width:number;height:number};

/** Nearest depth in each cell of a grid laid over the photo. */
export function photoDepth(f:Frame,width=FULL_W,height=FULL_H):PhotoDepth|undefined{
  const camera=f.registered?f:photoCamera(f);
  if(!camera)return;
  const metres=new Float32Array(width*height);
  projectDepth(f,camera,(_,u,v,z)=>{
    const i=Math.floor(v*height)*width+Math.floor(u*width);
    if(!metres[i]||z<metres[i]!)metres[i]=z;
  });
  return {camera,metres,width,height};
}

export const inches=(m:number)=>Math.round(m/INCH_M);

export function lens({camera}:PhotoDepth){
  const p=camera.projection,m=camera.pose;
  const wide=Math.round(2*Math.atan(1/p[0]!)*180/Math.PI),tall=Math.round(2*Math.atan(1/p[5]!)*180/Math.PI);
  const pitch=Math.round(Math.asin(Math.max(-1,Math.min(1,-m[9]!)))*180/Math.PI);
  return `The camera sees ${wide} degrees across and ${tall} degrees down. It is ${inches(m[13]!)} in above the floor, pitched ${pitch} degrees (negative looks down).`;
}

// Lets the model turn any reading into a place in the room by itself.
export function geometry({camera}:PhotoDepth){
  const p=camera.projection,m=camera.pose;
  const n=(v:number)=>Math.round(v*1000)/1000;
  return `A reading of d inches at photo position (u,v), with u from 0 at the left to 1 at the right and v from 0 at the top to 1 at the bottom, is at camera coordinates a = (2u - 1 + ${n(p[8]!)}) * d / ${n(p[0]!)} to the right, b = (1 - 2v + ${n(p[9]!)}) * d / ${n(p[5]!)} upward, d forward. Room coordinates, y up: (x,y,z) = a*(${n(m[0]!)},${n(m[1]!)},${n(m[2]!)}) + b*(${n(m[4]!)},${n(m[5]!)},${n(m[6]!)}) - d*(${n(m[8]!)},${n(m[9]!)},${n(m[10]!)}). Height above the floor is ${inches(m[13]!)} + y. The distance between two places is the length of the difference of their (x,y,z).`;
}

/** Readings inside a box of the photo (0 to 1), thinned only if too many. */
export function depthText(d:PhotoDepth,left=0,top=0,right=1,bottom=1,limit=MAX_CELLS){
  const {width,height,metres}=d;
  const cell=(t:number,n:number)=>Math.max(0,Math.min(n-1,Math.floor(t*n)));
  const x0=cell(Math.min(left,right),width),x1=cell(Math.max(left,right),width);
  const y0=cell(Math.min(top,bottom),height),y1=cell(Math.max(top,bottom),height);
  const step=Math.max(1,Math.ceil(Math.sqrt((x1-x0+1)*(y1-y0+1)/limit)));
  const rows:string[]=[];
  for(let y=y0;y<=y1;y+=step){
    const values:number[]=[];
    for(let x=x0;x<=x1;x+=step){
      // The nearest reading in the block, so thinning never drops a thin part.
      let near=0;
      for(let j=y;j<Math.min(y+step,y1+1);j++)for(let i=x;i<Math.min(x+step,x1+1);i++){
        const m=metres[j*width+i]!;
        if(m&&(!near||m<near))near=m;
      }
      values.push(near?inches(near):0);
    }
    rows.push('v='+((y+step/2)/height).toFixed(3)+': '+values.join(' '));
  }
  return `Each row starts with its v. Values run left to right from u=${((x0+step/2)/width).toFixed(3)} in steps of ${(step/width).toFixed(4)}. Each is the distance in inches along the camera's viewing axis to the nearest surface; 0 means no reading.\n${rows.join('\n')}`;
}

