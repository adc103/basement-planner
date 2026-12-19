import type {Frame,UV} from '../core/photo-measure.js';
import type {AIPhotoContext} from '../core/aiContext.js';

export type Attempt={trace?:unknown[];name:string;args:{photoIndex:number;points?:UV[];outline?:UV[];support?:UV;corners?:UV[];at?:UV;box?:number[];start?:UV;end?:UV;view?:string};result:unknown};
export type CaptureEvidence={
  sensor?:Record<string,unknown>; raw?:Uint8Array; grid?:Frame;
  meshes?:{label:string;matrix:number[];vertices:Float32Array;indices:Uint32Array}[];
};
export type CaptureRecord={
  timestamp:string; photo:Blob;guide?:Blob;context?:AIPhotoContext;original?:HTMLCanvasElement;
  frame?:Frame;evidence:CaptureEvidence;attempts:Attempt[];diagnostics:Record<string,unknown>;
};

// One shutter only, detached from texture disposal and provider payloads.
// No storage, raw chat, media device IDs, or automatic uploads.
let latest:CaptureRecord|undefined;
export function rememberCapture(record:CaptureRecord){latest=record;}
export function lastCapture(){return latest;}
export function discardCapture(){latest=undefined;}
export function recordAttempt(f:Frame|undefined,attempt:Attempt){
  if(!latest||!f||latest.frame!==f)return;
  if(latest.attempts.length>=40)latest.attempts.shift();
  latest.attempts.push(attempt);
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
