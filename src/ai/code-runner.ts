// Lets the model measure a photo with its own JavaScript. The code runs in the same
// locked-down sandbox as model scripts: no network, storage, page or credentials.
import {projectDepth} from '../core/photo-path.js';
import type {Frame} from '../core/photo-measure.js';
import {runSandboxed} from '../plan/model-sandbox.js';
import {INCH_M} from '../core/units.js';

export const CODE_TIMEOUT_MS=15000;
export type CodeData={
  u:Float32Array;v:Float32Array;d:Float32Array;
  projection:number[];pose:number[];transform:Frame['transform'];floorZ:number;
  photo?:{width:number;height:number;rgba:Uint8ClampedArray};
};
export type CodeRun={value?:unknown;logs:string[];error?:string};
export type Sandbox=(program:string,data:CodeData,signal?:AbortSignal)=>Promise<CodeRun>;

/** Every depth reading that lands in the photo, with what places it in the room. */
export function codeData(f:Frame,camera:Frame,photo?:CodeData['photo']):CodeData{
  const u:number[]=[],v:number[]=[],d:number[]=[];
  projectDepth(f,camera,(_,x,y,z)=>{u.push(x);v.push(y);d.push(z/INCH_M);});
  return {u:Float32Array.from(u),v:Float32Array.from(v),d:Float32Array.from(d),
    projection:camera.projection,pose:camera.pose,transform:camera.transform,floorZ:f.floorIn??0,photo};
}

export async function photoPixels(blob:Blob):Promise<CodeData['photo']>{
  if(typeof createImageBitmap!=='function'||typeof OffscreenCanvas!=='function')return;
  const image=await createImageBitmap(blob);
  try{
    const ctx=new OffscreenCanvas(image.width,image.height).getContext('2d');
    if(!ctx)return;
    ctx.drawImage(image,0,0);
    return {width:image.width,height:image.height,rgba:ctx.getImageData(0,0,image.width,image.height).data};
  }finally{image.close();}
}

/** What the model is told it can use. Keep in step with PRELUDE. */
export const CODE_API=[
  'Your code is the body of a JavaScript function. Return a JSON value; console.log is returned too. No imports or network.',
  'readings: {count,u,v,d,x,y,z} typed arrays, one entry per depth reading that lands in the photo. u,v are photo position (0 to 1 from top left), d is inches along the camera axis, x,y are room plan inches, z is height in inches.',
  'floorZ: z of the floor. photo: {width,height,rgba} pixels, for finding edges (may be undefined). camera: [x,y,z] of the lens.',
  'point(u,v,d) gives [x,y,z]. project([x,y,z]) gives [u,v,d]. depthAt(u,v) gives the nearest reading d there, or 0. inside(polygon,u,v) tests a polygon of [u,v]. distance(a,b) is in inches.',
  'To draw your result in the room, return show: {subject, points: [[x,y,z],...], edges: [[i,j],...]} with up to 32 points and 32 edges. Draw what you measured: an outline, a box, the path of a frame. Each edge gets a length label.',
].join('\n');

const PRELUDE=`
const post=self.postMessage.bind(self);
self.onmessage=e=>{
  const logs=[];
  const text=x=>typeof x==='string'?x:JSON.stringify(x);
  let logged=0;
  const console={log:(...a)=>{const line=a.map(text).join(' ').slice(0,Math.min(800,6000-logged));if(line&&logs.length<60){logged+=line.length;logs.push(line)}}};
  console.warn=console.error=console.info=console.log;
  try{
    const {u,v,d,projection:p,pose:m,transform:t,floorZ,photo}=e.data;
    const INCH=0.0254,cos=Math.cos(t.theta),sin=Math.sin(t.theta);
    const point=(pu,pv,pd)=>{
      const depth=pd*INCH,a=(2*pu-1+p[8])*depth/p[0],b=(1-2*pv+p[9])*depth/p[5];
      const at=i=>m[i]*a+m[i+4]*b-m[i+8]*depth+m[i+12];
      const dx=(at(0)-t.tx)/INCH,dz=(at(2)-t.tz)/INCH;
      return [cos*dx+sin*dz,-sin*dx+cos*dz,at(1)/INCH];
    };
    const project=([px,py,pz])=>{
      const w=[(cos*px-sin*py)*INCH+t.tx-m[12],pz*INCH-m[13],(sin*px+cos*py)*INCH+t.tz-m[14]];
      const dot=i=>m[i]*w[0]+m[i+1]*w[1]+m[i+2]*w[2];
      const depth=-dot(8);
      return [(1+p[0]*dot(0)/depth-p[8])/2,(1-p[5]*dot(4)/depth+p[9])/2,depth/INCH];
    };
    const count=d.length,x=new Float32Array(count),y=new Float32Array(count),z=new Float32Array(count);
    const W=192,H=144,nearest=new Float32Array(W*H);
    for(let i=0;i<count;i++){
      const q=point(u[i],v[i],d[i]);x[i]=q[0];y[i]=q[1];z[i]=q[2];
      const c=Math.floor(v[i]*H)*W+Math.floor(u[i]*W);
      if(!nearest[c]||d[i]<nearest[c])nearest[c]=d[i];
    }
    const readings={count,u,v,d,x,y,z};
    const depthAt=(pu,pv)=>nearest[Math.min(H-1,Math.max(0,Math.floor(pv*H)))*W+Math.min(W-1,Math.max(0,Math.floor(pu*W)))];
    const inside=(poly,pu,pv)=>{
      let hit=false;
      for(let i=0,j=poly.length-1;i<poly.length;j=i++){
        const [xi,yi]=poly[i],[xj,yj]=poly[j];
        if((yi>pv)!==(yj>pv)&&pu<(xj-xi)*(pv-yi)/(yj-yi)+xi)hit=!hit;
      }
      return hit;
    };
    const distance=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1],a[2]-b[2]);
    const value=run({readings,floorZ,photo,camera:[...point(.5,.5,0)],point,project,depthAt,inside,distance,console});
    post({value,logs});
  }catch(error){post({error:String(error&&error.message||error).slice(0,600),logs});}
};
`;

export function codeProgram(code:string){
  return PRELUDE+'\nfunction run({readings,floorZ,photo,camera,point,project,depthAt,inside,distance,console}){\n'+code+'\n}';
}

export const sandbox:Sandbox=(program,data,signal)=>
  runSandboxed(program,data,signal,CODE_TIMEOUT_MS) as Promise<CodeRun>;
