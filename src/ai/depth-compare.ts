// A side-by-side trial of ways to hand depth to the model: the same shot and
// question each time, so only the way depth reaches it differs.
import {photoCamera,projectDepth} from '../core/photo-path.js';
import type {Frame} from '../core/photo-measure.js';
import {INCH_M} from '../core/units.js';
import {photoJPEG} from '../capture/photo-jpeg.js';
import {createAIClient,jpegMessage,type AIMessage,type CallBatch} from './client.js';
import {redactAISecrets,type AIConfig} from './config.js';

export const METHODS=['photo only','depth picture','number grid','numbered marks','full depth','depth on request'] as const;
export type Method=typeof METHODS[number];
export type Trial={method:Method;seconds:number;reply?:string;error?:string;answeredBy?:string;reads?:string[]};

const W=64,H=48,MARKS_X=10,MARKS_Y=8;
// About one cell per headset depth reading inside the photo.
const FULL_W=192,FULL_H=144,MAX_CELLS=6000,MAX_ROUNDS=6;
export type PhotoDepth={camera:Frame;metres:Float32Array;width:number;height:number};

/** Nearest depth in each cell of a grid laid over the photo. */
export function photoDepth(f:Frame,width=W,height=H):PhotoDepth|undefined{
  const camera=f.registered?f:photoCamera(f);
  if(!camera)return;
  const metres=new Float32Array(width*height);
  projectDepth(f,camera,(_,u,v,z)=>{
    const i=Math.floor(v*height)*width+Math.floor(u*width);
    if(!metres[i]||z<metres[i]!)metres[i]=z;
  });
  return {camera,metres,width,height};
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
export function marks({camera,metres,width:W,height:H}:PhotoDepth):Mark[]{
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

// Lets the model turn any reading into a place in the room by itself.
function geometry({camera}:PhotoDepth){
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

const READ_DEPTH={type:'function' as const,function:{name:'readDepth',
  description:'Depth readings inside a box of the photo, given as fractions from 0 to 1 with the origin at the top left. A small box comes at full detail; a large one is thinned.',
  parameters:{type:'object',additionalProperties:false,required:['left','top','right','bottom'],
    properties:{left:{type:'number'},top:{type:'number'},right:{type:'number'},bottom:{type:'number'}}}}};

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

async function request(shot:Shot,method:Method,signal:AbortSignal):Promise<{message:AIMessage;image?:Blob;fine?:PhotoDepth}|undefined>{
  const ask=`Question: ${shot.question}`;
  if(method==='photo only')return {message:await jpegMessage(ask,shot.photo,signal)};
  if(method==='depth picture'){
    if(!shot.guide)return;
    return {message:await jpegMessage(ask+'\nThe second image is a depth view of the same capture from a slightly different position. Nearer is brighter, higher is warmer, black is missing and white highlights depth jumps.',[shot.photo,shot.guide],signal)};
  }
  if(method==='full depth'||method==='depth on request'){
    const fine=photoDepth(shot.frame,FULL_W,FULL_H);
    if(!fine)return;
    const about=ask+'\n'+lens(fine)+'\n'+geometry(fine)+'\n';
    return {fine,message:await jpegMessage(about+(method==='full depth'?depthText(fine,0,0,1,1,FULL_W*FULL_H):
      'You have depth for this photo. Call readDepth for any area you want to see, as often as you need, then decide the sizes from the readings. Check thin parts closely: a reading beside or behind a thin part is farther than the part itself.'),shot.photo,signal)};
  }
  const depth=photoDepth(shot.frame);
  if(!depth)return;
  if(method==='number grid')return {message:await jpegMessage(ask+'\n'+gridText(depth),shot.photo,signal)};
  const list=marks(depth),image=await marksImage(shot.photo,list,signal);
  if(!image)return;
  return {message:await jpegMessage(ask+'\n'+marksText(list),[shot.photo,image],signal),image};
}

type Client=ReturnType<typeof createAIClient>;

/** The model picks what to read; the last round offers no tool. */
async function answerWithReads(ai:Client,messages:AIMessage[],fine:PhotoDepth,signal:AbortSignal,reads:string[]){
  for(let round=0;;round++){
    const batch:CallBatch={definitions:[READ_DEPTH],calls:[]};
    const reply=await ai.complete(messages,signal,undefined,undefined,round<MAX_ROUNDS?batch:undefined);
    if(!batch.calls.length)return reply;
    messages.push({role:'assistant',content:reply,tool_calls:batch.calls});
    for(const call of batch.calls){
      let content:string;
      try{
        const a=JSON.parse(call.function.arguments) as Record<string,unknown>;
        const box=['left','top','right','bottom'].map(k=>a[k]);
        if(call.function.name!=='readDepth'||!box.every(Number.isFinite))throw Error();
        const [left,top,right,bottom]=box as number[];
        reads.push(box.join(','));
        content=depthText(fine,left,top,right,bottom);
      }catch{content='Call readDepth with numeric left, top, right and bottom.';}
      messages.push({role:'tool',tool_call_id:call.id,content});
    }
  }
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
      const messages:AIMessage[]=[{role:'system',content:SYSTEM},built.message];
      const reads:string[]=[];
      const reply=method==='depth on request'?await answerWithReads(ai,messages,built.fine!,signal,reads):
        await ai.complete(messages,signal);
      trials.push({method,seconds:seconds(),reply:redactAISecrets(reply),answeredBy:ai.answeredBy,...(reads.length?{reads}:{})});
    }catch(error){
      signal.throwIfAborted();
      trials.push({method,seconds:seconds(),error:redactAISecrets(error instanceof Error?error.message:String(error))});
    }
  }
  return {trials,marked};
}
