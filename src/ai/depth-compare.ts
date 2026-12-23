// A side-by-side trial of ways to hand depth to the model: the same shot and
// question each time, with no tools, so only the form of the depth differs.
import {photoCamera,projectDepth} from '../core/photo-path.js';
import type {Frame} from '../core/photo-measure.js';
import {INCH_M} from '../core/units.js';
import {photoJPEG} from '../capture/photo-jpeg.js';
import {createAIClient,jpegMessage,type AIMessage} from './client.js';
import {redactAISecrets,type AIConfig} from './config.js';

export const METHODS=['photo only','depth picture','number grid','numbered marks'] as const;
export type Method=typeof METHODS[number];
export type Trial={method:Method;seconds:number;reply?:string;error?:string;answeredBy?:string};

const W=64,H=48,MARKS_X=10,MARKS_Y=8;
export type PhotoDepth={camera:Frame;metres:Float32Array};

/** Nearest depth in each cell of a 64 x 48 grid laid over the photo. */
export function photoDepth(f:Frame):PhotoDepth|undefined{
  const camera=f.registered?f:photoCamera(f);
  if(!camera)return;
  const metres=new Float32Array(W*H);
  projectDepth(f,camera,(_,u,v,z)=>{
    const i=Math.floor(v*H)*W+Math.floor(u*W);
    if(!metres[i]||z<metres[i]!)metres[i]=z;
  });
  return {camera,metres};
}

const inches=(m:number)=>Math.round(m/INCH_M);

function lens({camera}:PhotoDepth){
  const p=camera.projection,m=camera.pose;
  const wide=Math.round(2*Math.atan(1/p[0]!)*180/Math.PI),tall=Math.round(2*Math.atan(1/p[5]!)*180/Math.PI);
  const pitch=Math.round(Math.asin(Math.max(-1,Math.min(1,-m[9]!)))*180/Math.PI);
  return `The camera sees ${wide} degrees across and ${tall} degrees down. It is ${inches(m[13]!)} in above the floor, pitched ${pitch} degrees (negative looks down).`;
}

export function gridText(d:PhotoDepth){
  const rows:string[]=[];
  for(let y=0;y<H;y++)rows.push(Array.from(d.metres.subarray(y*W,(y+1)*W),m=>m?inches(m):0).join(' '));
  return `${lens(d)}\nDepth grid laid over the photo, ${W} columns by ${H} rows, top row first. Each number is the distance in inches along the camera's viewing axis to the nearest surface in that cell. 0 means no reading.\n${rows.join('\n')}`;
}

export type Mark={id:number;u:number;v:number;right:number;height:number;forward:number};

/** Evenly spaced points on the photo with their place in the room. */
export function marks({camera,metres}:PhotoDepth):Mark[]{
  const p=camera.projection,m=camera.pose;
  // The camera's level heading, so "right" and "forward" lie along the floor.
  const length=Math.hypot(m[8]!,m[10]!)||1,fx=-m[8]!/length,fz=-m[10]!/length;
  const out:Mark[]=[];
  let id=0;
  for(let row=0;row<MARKS_Y;row++)for(let col=0;col<MARKS_X;col++){
    id++;
    const x=Math.floor((col+.5)*W/MARKS_X),y=Math.floor((row+.5)*H/MARKS_Y);
    const d=metres[y*W+x]!;
    if(!d)continue;
    const u=(x+.5)/W,v=(y+.5)/H;
    const a=(2*u-1+p[8]!)*d/p[0]!,b=(1-2*v+p[9]!)*d/p[5]!;
    const at=(i:number)=>m[i]!*a+m[i+4]!*b-m[i+8]!*d;
    const dx=at(0),dz=at(2);
    out.push({id,u,v,right:inches(-dx*fz+dz*fx),height:inches(at(1)+m[13]!),forward:inches(dx*fx+dz*fz)});
  }
  return out;
}

export function marksText(list:readonly Mark[]){
  return 'The second image is the same photo with numbered marks. Each line gives a mark\'s place in inches: right of the camera, height above the floor, and forward from the camera along the floor. Marks without a depth reading are left out.\n'+
    list.map(k=>`${k.id}: right ${k.right}, height ${k.height}, forward ${k.forward}`).join('\n');
}

export async function marksImage(photo:Blob,list:readonly Mark[],signal:AbortSignal){
  const image=await createImageBitmap(photo);
  try{
    const canvas=document.createElement('canvas');
    canvas.width=image.width;canvas.height=image.height;
    const ctx=canvas.getContext('2d');
    if(!ctx)return;
    ctx.drawImage(image,0,0);
    ctx.font='bold 13px sans-serif';ctx.textBaseline='middle';ctx.lineWidth=3;
    ctx.strokeStyle='#000';ctx.fillStyle='#ff0';
    for(const {id,u,v} of list){
      const x=u*canvas.width,y=v*canvas.height;
      ctx.fillRect(x-2,y-2,4,4);
      ctx.strokeText(String(id),x+4,y);ctx.fillText(String(id),x+4,y);
    }
    return await photoJPEG(canvas,signal,.9);
  }finally{image.close();}
}

const SYSTEM='You estimate real sizes from one photo taken in a room. Answer the question about the subject; if it names none, use what is at the centre of the photo. Reply with one JSON object only: {"subject":string,"widthIn":number|null,"heightIn":number|null,"depthIn":number|null,"note":string}. All sizes in inches. Width is the left-to-right size, height is vertical, depth is front to back. Use null for a size you cannot estimate. In note, say in one or two sentences how you got the numbers.';

export type Shot={photo:Blob;guide?:Blob;frame:Frame;question:string};

async function request(shot:Shot,method:Method,signal:AbortSignal):Promise<{message:AIMessage;image?:Blob}|undefined>{
  const ask=`Question: ${shot.question}`;
  if(method==='photo only')return {message:await jpegMessage(ask,shot.photo,signal)};
  if(method==='depth picture'){
    if(!shot.guide)return;
    return {message:await jpegMessage(ask+'\nThe second image is a depth view of the same capture from a slightly different position. Nearer is brighter, higher is warmer, black is missing and white highlights depth jumps.',[shot.photo,shot.guide],signal)};
  }
  const depth=photoDepth(shot.frame);
  if(!depth)return;
  if(method==='number grid')return {message:await jpegMessage(ask+'\n'+gridText(depth),shot.photo,signal)};
  const list=marks(depth),image=await marksImage(shot.photo,list,signal);
  if(!image)return;
  return {message:await jpegMessage(ask+'\n'+marksText(list),[shot.photo,image],signal),image};
}

/** One method at a time, so a slow or failed request costs only its own row. */
export async function compareShot(config:AIConfig,shot:Shot,signal:AbortSignal,
  progress?:(method:Method)=>void,client=createAIClient){
  const trials:Trial[]=[];
  let marked:Blob|undefined;
  for(const method of METHODS){
    signal.throwIfAborted();
    progress?.(method);
    const start=performance.now();
    const seconds=()=>Math.round((performance.now()-start)/100)/10;
    try{
      const built=await request(shot,method,signal);
      if(!built){trials.push({method,seconds:0,error:'No input for this method on this shot.'});continue;}
      marked=built.image??marked;
      const ai=client(config);
      const reply=await ai.complete([{role:'system',content:SYSTEM},built.message],signal);
      trials.push({method,seconds:seconds(),reply:redactAISecrets(reply),answeredBy:ai.answeredBy});
    }catch(error){
      signal.throwIfAborted();
      trials.push({method,seconds:seconds(),error:redactAISecrets(error instanceof Error?error.message:String(error))});
    }
  }
  return {trials,marked};
}
