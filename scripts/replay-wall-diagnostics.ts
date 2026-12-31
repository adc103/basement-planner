// npx vite-node scripts/replay-wall-diagnostics.ts -- path/to/wall-test.zip
import { readFileSync } from 'node:fs';
import { unpack } from '../src/lab/replay.js';
import { decode } from '../src/lab/depth-decode.js';
import { WallModel } from '../src/lab/reconstruction/model.js';
import { cornerDifference, type ModelTrace, type RGBRecord } from '../src/lab/wall-diagnostics.js';
const file=process.argv.at(-1);
if(!file?.endsWith('.zip'))throw Error('Pass the path to a Wall Lab diagnostic ZIP');
const {meta,data}=unpack(readFileSync(file));
const diagnostic=meta as unknown as {models?:ModelTrace[];rgb?:RGBRecord[];events:Record<string,unknown>[];report:Record<string,unknown>};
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
