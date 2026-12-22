// npx tsx scripts/replay-photo.ts path/to/quest-capture.zip [shot number, for a ZIP of several]
import {readFileSync} from 'node:fs';
import {unzipSync,strFromU8} from 'fflate';
import {measureFace} from '../src/core/photo-face.js';
import {measureSurface} from '../src/core/photo-surface.js';
import {measurePath} from '../src/core/photo-path.js';
import {probe,span,type Frame} from '../src/core/photo-measure.js';
import {inspectTop} from '../src/core/photo-top.js';
import {measureTop} from '../src/core/photo-rectangle.js';
import {questTable} from '../src/core/quest-photo.js';

const shot=process.argv[3]?'shot-'+process.argv[3].padStart(2,'0')+'/':'';
const zip=unzipSync(readFileSync(process.argv[2]),{filter:file=>
  (file.name===shot+'capture.json'||file.name===shot+'depth-mm.u16')&&file.originalSize<8000000});
if(!zip[shot+'capture.json'])throw Error('No capture there. For a ZIP of several shots, give the shot number.');
const meta=JSON.parse(strFromU8(zip[shot+'capture.json']));
if(meta.version!==1||!meta.verified)throw Error('No verified depth in this capture.');
const raw=zip[shot+'depth-mm.u16'],n=meta.frame.width*meta.frame.height;
if(!Number.isSafeInteger(n)||n<1||n>384*384||raw.length!==2*n)throw Error('Invalid grid.');
const view=new DataView(raw.buffer,raw.byteOffset,raw.byteLength);
const f:Frame={...meta.frame,mm:Uint16Array.from({length:n},(_,i)=>view.getUint16(i*2,true))};
const report=meta.attempts.map(({name,args:a,result}:any)=>{
  const run=()=>{
    if(a.outline&&a.face)return measureFace(f,a.outline,a.view);
    if(a.outline)return measureSurface(f,a.outline,a.view,a.support);
    if(a.points)return measurePath(f,a.points,a.view);
    if(a.corners)return a.view==='photo'&&!f.registered?questTable(f,a.corners):measureTop(f,a.corners);
    if(a.start&&a.end)return span(probe(f,a.start).point,probe(f,a.end).point);
    const dv=meta.context.depthView;
    const at=a.pointer?dv.pointer:a.at??dv.target;
    return name==='probeSurface'?probe(f,at):inspectTop(f,at);
  };
  try{return {name,args:a,original:result,replayed:run()};}
  catch(e){return {name,args:a,original:result,error:String(e)};}
});
console.log(JSON.stringify({timestamp:meta.timestamp,width:f.width,height:f.height,report},null,2));
