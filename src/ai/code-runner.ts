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
  /** What earlier runs on this photo put in keep. */
  keep?:Record<string,unknown>;
};
export type CodeRun={value?:unknown;logs:string[];error?:string;keep?:Record<string,unknown>};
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
  'keep: an object that lasts between your runs on this photo while you answer. Put JSON values there (a plane, chosen points, sizes) instead of working them out again. Functions are not kept.',
  'Ready-made, use or ignore: within(polygon) lists the readings inside a polygon of [u,v] as [x,y,z,u,v,d]. fitPlane(points,tolerance=1) fits them, trimming points further than tolerance inches, to {point,normal,rmse,count}, or null. floor is that fit for readings near floorZ (rugs and clutter can tilt it). uprightPlane(a,b) is the vertical plane through two room points. onPlane(u,v,plane) is where the lens ray through a photo point meets a plane, or null.',
  'check(points,edges,tolerance=2) compares a shape with the depth readings along each edge: samples, match (a reading there agrees), farther (depth sees past it), nearer (something is in front), unseen, medianOffIn (reading minus shape along the camera axis). Try it on your shape before drawing; thin parts and edges at the outline naturally read farther in places.',
  'To draw your result in the room, return show: {subject, points: [[x,y,z],...], edges: [[i,j],...]} with up to 32 points and 32 edges. Draw what you measured: an outline, a box, the path of a frame. Each edge gets a length label.',
].join('\n');

const PRELUDE=`
const post=self.postMessage.bind(self);
self.onmessage=e=>{
  const logs=[];
  const text=x=>typeof x==='string'?x:JSON.stringify(x);
  let logged=0;
  let keep={};
  const kept=()=>{try{if(JSON.stringify(keep).length<=100000)return keep;console.log('keep is too large and was not saved.')}catch(error){console.log('keep holds something that is not JSON and was not saved.')}};
  const console={log:(...a)=>{const line=a.map(text).join(' ').slice(0,Math.min(800,6000-logged));if(line&&logs.length<60){logged+=line.length;logs.push(line)}}};
  console.warn=console.error=console.info=console.log;
  try{
    const {u,v,d,projection:p,pose:m,transform:t,floorZ,photo}=e.data;
    keep=e.data.keep||{};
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
    const camera=point(.5,.5,0);
    const dot3=(a,b)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
    const minus=(a,b)=>[a[0]-b[0],a[1]-b[1],a[2]-b[2]];
    const within=poly=>{
      const out=[];
      for(let i=0;i<count;i++)if(inside(poly,u[i],v[i]))out.push([x[i],y[i],z[i],u[i],v[i],d[i]]);
      return out;
    };
    // Least squares plane: the normal is the direction the points spread least.
    const fit=points=>{
      const c=[0,0,0];
      for(const q of points)for(let k=0;k<3;k++)c[k]+=q[k]/points.length;
      const s=[[0,0,0],[0,0,0],[0,0,0]];
      for(const q of points){const r=minus(q,c);for(let i=0;i<3;i++)for(let j=0;j<3;j++)s[i][j]+=r[i]*r[j];}
      const vec=[[1,0,0],[0,1,0],[0,0,1]];
      for(let turn=0;turn<30;turn++){
        let a=0,b=1;
        for(const [i,j] of [[0,2],[1,2]])if(Math.abs(s[i][j])>Math.abs(s[a][b])){a=i;b=j;}
        if(Math.abs(s[a][b])<1e-12)break;
        const angle=.5*Math.atan2(2*s[a][b],s[b][b]-s[a][a]),co=Math.cos(angle),si=Math.sin(angle);
        for(const rows of [s,vec])for(const row of rows){const p0=row[a],q0=row[b];row[a]=co*p0-si*q0;row[b]=si*p0+co*q0;}
        for(let k=0;k<3;k++){const p0=s[a][k],q0=s[b][k];s[a][k]=co*p0-si*q0;s[b][k]=si*p0+co*q0;}
      }
      let low=0;
      for(let i=1;i<3;i++)if(s[i][i]<s[low][low])low=i;
      return {point:c,normal:[vec[0][low],vec[1][low],vec[2][low]]};
    };
    const fitPlane=(points,tolerance=1)=>{
      let used=points,plane;
      for(let pass=0;pass<4;pass++){
        if(used.length<3)return null;
        plane=fit(used);
        const off=q=>Math.abs(dot3(minus(q,plane.point),plane.normal));
        const next=points.filter(q=>off(q)<=(pass<2?tolerance*2:tolerance));
        if(next.length<3)break;
        used=next;
      }
      plane=fit(used);
      // Point the normal at the camera.
      if(dot3(minus(camera,plane.point),plane.normal)<0)plane.normal=plane.normal.map(n=>-n);
      let sum=0;
      for(const q of used)sum+=dot3(minus(q,plane.point),plane.normal)**2;
      return {point:plane.point,normal:plane.normal,rmse:Math.sqrt(sum/used.length),count:used.length};
    };
    const onPlane=(pu,pv,plane)=>{
      const ray=minus(point(pu,pv,1),camera),t=dot3(minus(plane.point,camera),plane.normal)/dot3(ray,plane.normal);
      return t>0&&Number.isFinite(t)?[camera[0]+t*ray[0],camera[1]+t*ray[1],camera[2]+t*ray[2]]:null;
    };
    const uprightPlane=(a,b)=>{
      const nx=a[1]-b[1],ny=b[0]-a[0],len=Math.hypot(nx,ny)||1;
      return {point:[a[0],a[1],a[2]],normal:[nx/len,ny/len,0]};
    };
    let cells;
    const check=(points,edges,tolerance=2)=>{
      if(!cells){
        cells=Array.from({length:W*H},()=>[]);
        for(let i=0;i<count;i++)cells[Math.min(H-1,Math.floor(v[i]*H))*W+Math.min(W-1,Math.floor(u[i]*W))].push(d[i]);
      }
      return (edges||points.slice(1).map((_,i)=>[i,i+1])).map(([a,b])=>{
        const out={edge:[a,b],samples:0,match:0,farther:0,nearer:0,unseen:0,medianOffIn:null},offs=[];
        for(let s=0;s<=24;s++){
          const [pu,pv,pd]=project(points[a].map((value,k)=>value+(points[b][k]-value)*s/24));
          if(!(pd>0&&pu>=0&&pu<1&&pv>=0&&pv<1))continue;
          out.samples++;
          const column=Math.floor(pu*W),row=Math.floor(pv*H);
          let best=Infinity;
          for(let j=Math.max(0,row-1);j<=Math.min(H-1,row+1);j++)for(let i=Math.max(0,column-1);i<=Math.min(W-1,column+1);i++)
            for(const at of cells[j*W+i])if(Math.abs(at-pd)<Math.abs(best))best=at-pd;
          if(best===Infinity){out.unseen++;continue;}
          offs.push(best);
          if(Math.abs(best)<=tolerance)out.match++;else if(best>0)out.farther++;else out.nearer++;
        }
        offs.sort((l,r)=>l-r);
        if(offs.length)out.medianOffIn=Math.round(offs[offs.length>>1]*10)/10;
        return out;
      });
    };
    // Only a roughly level fit is a floor: the foot of a wall is near floorZ too.
    const low=fitPlane(Array.from({length:count},(_,i)=>i).filter(i=>Math.abs(z[i]-floorZ)<=3).map(i=>[x[i],y[i],z[i]]));
    const floor=low&&low.normal[2]>.95?low:{point:[0,0,floorZ],normal:[0,0,1],rmse:null,count:0};
    const value=run({readings,floorZ,photo,camera:[...camera],point,project,depthAt,inside,distance,console,keep,floor,within,fitPlane,onPlane,uprightPlane,check});
    post({value,logs,keep:kept()});
  }catch(error){post({error:String(error&&error.message||error).slice(0,600),logs,keep:kept()});}
};
`;

export function codeProgram(code:string){
  return PRELUDE+'\nfunction run({readings,floorZ,photo,camera,point,project,depthAt,inside,distance,console,keep,floor,within,fitPlane,onPlane,uprightPlane,check}){\n'+code+'\n}';
}

export const sandbox:Sandbox=(program,data,signal)=>
  runSandboxed(program,data,signal,CODE_TIMEOUT_MS) as Promise<CodeRun>;
