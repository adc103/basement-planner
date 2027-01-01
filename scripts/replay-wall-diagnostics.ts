// npx vite-node scripts/replay-wall-diagnostics.ts -- path/to/wall-test.zip
import { readFileSync } from 'node:fs';
import { unzipSync } from 'fflate';
import { MeshModel, meshDifference, type MeshTrace } from '../src/lab/reconstruction/mesh-model.js';
import { restoreScene, type SceneCapture } from '../src/lab/reconstruction/mesh-recording.js';
import { unpack } from '../src/lab/replay.js';
import { decode } from '../src/lab/depth-decode.js';
import { WallModel } from '../src/lab/reconstruction/model.js';
import { cornerDifference, type ModelTrace, type RGBRecord } from '../src/lab/wall-diagnostics.js';
const file=process.argv.at(-1);
if(!file?.endsWith('.zip'))throw Error('Pass the path to a Wall Lab diagnostic ZIP');
const input=readFileSync(file),{meta,data}=unpack(input);
const diagnostic=meta as unknown as {schema?:string;meshModels?:MeshTrace[];sceneCaptures?:SceneCapture[];models?:ModelTrace[];rgb?:RGBRecord[];events:Record<string,unknown>[];report:Record<string,unknown>};
if(diagnostic.schema==='mesh-wall-1-rgb'){
  const files=unzipSync(input,{filter:f=>/^mesh\/\d+-\d+\.(?:vertices|indices)\.bin$/.test(f.name)});
  const model=new MeshModel(),frames=new Map(meta.pictures.map(f=>[f.at,f])),scenes=new Map((diagnostic.sceneCaptures??[]).map(s=>[s.id,s]));
  let missing=0,changed=0;
  const queries=(diagnostic.meshModels??[]).map(trace=>{
    const f=frames.get(trace.request.at),scene=trace.request.sceneId===undefined?undefined:scenes.get(trace.request.sceneId);
    if(!f&&trace.response.accepted||trace.request.sceneId!==undefined&&!scene){missing++;return {at:trace.request.at,missing:true};}
    const r=model.run({...trace.request,frame:f?decode({...f,far:Number(f.far),rgba:data.subarray(f.start,f.start+f.width*f.height*4)},meta.report.flip??true):undefined,scene:scene?restoreScene(scene,files):undefined});
    const different=meshDifference(trace.response,r);if(different)changed++;
    return {at:trace.request.at,different,frames:r.snapshot.map.frames,triangles:r.snapshot.triangles,nativeTriangles:r.snapshot.nativeTriangles,candidates:r.snapshot.walls};
  });
  const clicks=diagnostic.events.filter(e=>typeof e.click==='number'&&e.outcome).map(e=>({...e,images:diagnostic.rgb?.filter(p=>p.clicks.includes(e.click as number)).map(p=>p.file)}));
  console.log(JSON.stringify({file,summary:{queries:queries.length,changed,missing,depthFrames:frames.size,rgbImages:diagnostic.rgb?.length??0,nativeScenes:scenes.size},report:diagnostic.report,clicks,queries},null,2));
  if(missing||changed)process.exitCode=1;
}else{
if(!diagnostic.models)throw Error('This recording predates chronological diagnostics; open it in Wall Lab for legacy replay.');
const model=new WallModel(),frames=new Map(meta.pictures.map(f=>[f.at,f]));
let changed=0,missing=0,queryOnly=0;
const queries=diagnostic.models.map(trace=>{
  const f=frames.get(trace.request.at);
  if(!f&&trace.response.accepted){missing++;return {at:trace.request.at,missing:true};}
  const frame=f?decode({...f,far:Number(f.far),rgba:data.subarray(f.start,f.start+f.width*f.height*4)},meta.report.flip??true):null;
  if(!frame)queryOnly++;
  const response=model.run(frame?{...trace.request,frame}:trace.request)!;
  const delta=cornerDifference(trace.response.corner,response.corner);
  if(delta===null||delta>1e-5||response.snapshot.frames!==trace.response.frames)changed++;
  return {at:trace.request.at,aim:trace.request.aim,original:trace.response.corner,replayed:response.corner,deltaMeters:delta,fit:response.fit,cacheHit:response.cacheHit};
});
const clicks=diagnostic.events.filter(e=>typeof e.click==='number'&&e.outcome).map(e=>({...e,images:diagnostic.rgb?.filter(p=>p.clicks.includes(e.click as number)).map(p=>p.file)}));
console.log(JSON.stringify({file,summary:{queries:queries.length,changed,missing,queryOnly,depthFrames:frames.size,rgbImages:diagnostic.rgb?.length??0},report:diagnostic.report,clicks,queries},null,2));
if(missing||changed)process.exitCode=1;

}
