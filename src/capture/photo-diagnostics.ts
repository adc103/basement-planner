import type {Frame,UV} from '../core/photo-measure.js';
import type {AIPhotoContext} from '../core/aiContext.js';

export type Attempt={at?:string;trace?:unknown[];name:string;args:{photoIndex:number;points?:UV[];outline?:UV[];support?:UV;corners?:UV[];at?:UV;box?:number[];start?:UV;end?:UV;view?:string;code?:string};result:unknown};
export type CaptureEvidence={
  optics?:import('../core/quest-optics.js').QuestOptics;
  press?:import('../core/press-depth.js').PressHit;
  sensor?:Record<string,unknown>; raw?:Uint8Array; grid?:Frame;
  meshes?:{label:string;matrix:number[];vertices:Float32Array;indices:Uint32Array}[];
};
export type CaptureRecord={
  timestamp:string; photo:Blob;guide?:Blob;context?:AIPhotoContext;original?:HTMLCanvasElement|Blob;
  frame?:Frame;evidence:CaptureEvidence;attempts:Attempt[];diagnostics:Record<string,unknown>;
  /** Depth-method trials, one per question asked about this shot. */
  comparisons?:Comparison[];
};

// The last few shutters, oldest first, detached from texture disposal and provider
// payloads. No storage, raw chat, media device IDs, or automatic uploads.
export type Comparison={model:string;question:string;trials:{error?:string}[];marked?:Blob};
export const MAX_CAPTURES=30;
let shots:CaptureRecord[]=[];
export function rememberCapture(record:CaptureRecord){
  const previous=shots.at(-1);
  if(previous)shrink(previous);
  shots=[...shots,record].slice(-MAX_CAPTURES);
}
export function allCaptures():readonly CaptureRecord[]{return shots;}
export function lastCapture(){return shots.at(-1);}
export function discardCapture(){shots=[];asked=[];chat=1;}
// Questions are numbered by chat, so the export can tell them apart.
let chat=1;
export function newChat(){if(asked.at(-1)?.chat===chat)chat++;}

// What was asked about the photos and what came back, for the private ZIP only.
export type Exchange={
  chat?:number;at:string;model:string;setting?:'quick'|'thorough';answeredBy?:string;question:string;seconds:number;reply?:string;error?:string;
  tools:{name:string;arguments:string;error?:string}[];thinking?:string[];frames:(Frame|undefined)[];
};
let asked:Exchange[]=[];
/** Returns the entry so a failure after the reply can still be noted on it. */
export function recordExchange(entry:Exchange){entry.chat=chat;asked=[...asked,entry].slice(-200);return entry;}
/** The newest question asked about this shot alone or with others. */
/** Each different question asked about this shot, in any chat, oldest first. */
export function questionsFor(f:Frame|undefined){return f?[...new Set(asked.filter(e=>e.frames.includes(f)).map(e=>e.question))]:[];}
export function questionFor(f:Frame|undefined){return f&&[...asked].reverse().find(e=>e.frames.includes(f))?.question;}
/** Exchanges with each photo named by its folder in the export. */
export function exchangeLog(records:readonly CaptureRecord[]=shots){
  return asked.map(({frames,...rest})=>({...rest,photos:frames.map(f=>{
    const i=f?records.findIndex(r=>r.frame===f):-1;
    return i<0?'not kept':records.length>1?'shot-'+String(i+1).padStart(2,'0'):'this shot';
  })}));
}
export function recordAttempt(f:Frame|undefined,attempt:Attempt){
  const shot=f&&shots.find(s=>s.frame===f);
  if(!shot)return;
  if(shot.attempts.length>=40)shot.attempts.shift();
  shot.attempts.push({at:new Date().toISOString(),...attempt});
}
// A full camera frame is several megabytes as a canvas. Older shots keep it as PNG.
function shrink(record:CaptureRecord){
  const canvas=record.original;
  if(!canvas||!('toBlob' in canvas))return;
  canvas.toBlob(blob=>{if(blob)record.original=blob;},'image/png');
}

type MeshData={meshSpace:XRSpace;semanticLabel?:string;vertices:Float32Array;indices:Uint32Array};
export function copyMeshes(frame:XRFrame,ref:XRReferenceSpace){
  const meshes:NonNullable<CaptureEvidence['meshes']>=[];
  let budget=8*1024*1024;
  for(const m of (frame as unknown as {detectedMeshes?:Iterable<MeshData>}).detectedMeshes??[]){
    try{
      const pose=frame.getPose(m.meshSpace,ref);
      const size=m.vertices.byteLength+m.indices.byteLength;
      if(!pose||pose.emulatedPosition||size>budget||meshes.length>=64)continue;
      meshes.push({label:m.semanticLabel??'',matrix:Array.from(pose.transform.matrix),
        vertices:new Float32Array(m.vertices),indices:new Uint32Array(m.indices)});
      budget-=size;
    }catch{ /* A mesh may disappear during capture. */ }
  }
  return meshes;
}
