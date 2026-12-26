import {worldToPlan} from '../core/alignment.js';
import {INCH_M} from '../core/units.js';
import {cameraOrigin,compareDepth,faceGapIn} from '../core/press-depth.js';
import {project} from '../core/photo-measure.js';
import {strToU8,zipSync} from 'fflate';
import {redactAISecrets} from '../ai/config.js';
import {photoCamera,projectDepth} from '../core/photo-path.js';
import type {Frame,UV} from '../core/photo-measure.js';
import {exchangeLog,type CaptureRecord} from './photo-diagnostics.js';
import {paintGuide} from './depth-guide.js';

function surface(w:number,h:number){
  const canvas=document.createElement('canvas');
  canvas.width=w;canvas.height=h;
  const ctx=canvas.getContext('2d');
  if(!ctx)throw Error('Canvas unavailable');
  return ctx;
}

async function png(canvas:HTMLCanvasElement){
  const blob=await new Promise<Blob>((resolve,reject)=>canvas.toBlob(b=>b?resolve(b):reject(Error('PNG unavailable')),'image/png'));
  return new Uint8Array(await blob.arrayBuffer());
}

function annotate(ctx:CanvasRenderingContext2D,r:CaptureRecord,view:string){
  const {width:w,height:h}=ctx.canvas;
  r.attempts.forEach(({args:a},i)=>{
    if((a.view??(r.frame?.registered?'photo':'depth-guide'))!==view)return;
    const pts=a.points??a.outline??a.corners??(a.at?[a.at]:a.start&&a.end?[a.start,a.end]:[]);
    ctx.strokeStyle=ctx.fillStyle='hsl('+((i*113+40)%360)+' 100% 62%)';
    ctx.lineWidth=2;ctx.font='bold 14px sans-serif';ctx.shadowColor='#000';ctx.shadowBlur=3;
    if(a.box){const [x,y,u,v]=a.box;ctx.strokeRect(x*w,y*h,(u-x)*w,(v-y)*h);}
    ctx.beginPath();
    pts.forEach(([x,y]:UV,j)=>{
      ctx.lineTo(x*w,y*h);ctx.fillRect(x*w-3,y*h-3,6,6);
      ctx.fillText((i+1)+'.'+(j+1),x*w+4,y*h-4);
    });
    if(a.corners||a.outline)ctx.closePath();
    ctx.stroke();
    if(a.support){
      const x=a.support[0]*w,y=a.support[1]*h;
      ctx.beginPath();ctx.arc(x,y,6,0,2*Math.PI);ctx.stroke();
      ctx.fillText((i+1)+' support',x+8,y);
    }
  });
}

export async function archiveFiles(r:CaptureRecord,report:string){
  const files:Record<string,Uint8Array>={'report.txt':strToU8(report),'photo.jpg':new Uint8Array(await r.photo.arrayBuffer())};
  const {raw,meshes,sensor,grid}=r.evidence;
  const f=r.frame??grid;
  if(raw)files['readback.bin']=raw;
  if(r.guide)files['depth-guide.jpg']=new Uint8Array(await r.guide.arrayBuffer());
  if(r.comparisons?.length){
    files['compare.json']=strToU8(redactAISecrets(JSON.stringify(r.comparisons.map(({marked,...rest})=>rest),null,2)));
    const marked=r.comparisons.at(-1)?.marked;
    if(marked)files['compare-marks.jpg']=new Uint8Array(await marked.arrayBuffer());
  }
  const room=meshes?.map(({label,matrix,vertices,indices},i)=>{
    const positions='mesh/'+i+'.xyz.f32',triangles='mesh/'+i+'.indices.u32';
    files[positions]=new Uint8Array(vertices.buffer,vertices.byteOffset,vertices.byteLength);
    files[triangles]=new Uint8Array(indices.buffer,indices.byteOffset,indices.byteLength);
    return {label,matrix,positions,triangles};
  });
  const camera=r.frame&&photoCamera(r.frame);
  const side=r.frame?.quest?.optics?.side;
  const press=r.evidence.press;
  const rgb=f?.registered?f:camera;
  const comparable=press&&f&&press.epoch===f.epoch;
  const photoUV=comparable&&rgb?project(rgb,press.point):undefined;
  const trigger=press?{
    ...press,photoDepth:compareDepth(press,f),
    photoDelayMs:comparable?f.time-press.atMs:undefined,
    photoUV,
    // In plan coordinates, positive means farther from the original camera.
    outline:comparable?f.placed?.map(p=>{
      const drawn=p.drawnM.map(([x,y,z])=>{
        const q=worldToPlan(p.planNow,{x,z});
        return [q.x,q.y,y/INCH_M];
      });
      const origin=cameraOrigin(rgb??f);
      return {at:p.at,why:p.why,
        signedRayGapIn:faceGapIn(press.point,origin,p.planIn,p.edges),
        drawnRayGapIn:faceGapIn(press.point,origin,drawn,p.edges)};
    }):undefined,
  }:{status:'no physical hit at trigger down'};
  const cameras=camera&&side?[{side,camera}]:[];
  const meta=f?(( {mm,...rest}:Frame )=>rest)(f):undefined;
  if(f){
    const data=new Uint8Array(f.mm.length*2);
    const dv=new DataView(data.buffer);
    f.mm.forEach((d,i)=>dv.setUint16(2*i,d,true));
    files['depth-mm.u16']=data;
  }
  const warnings:string[]=[];
  async function optional(name:string,make:()=>Promise<Uint8Array>){
    try{files[name]=await make();}catch{warnings.push(name+' unavailable');}
  }
  const original=r.original;
  if(original)await optional('original.png',async()=>'toBlob' in original?png(original):new Uint8Array(await original.arrayBuffer()));
  if(f)await optional('depth.png',async()=>{
    const ctx=surface(f.width,f.height),image=ctx.createImageData(f.width,f.height);
    paintGuide(f,image.data);ctx.putImageData(image,0,0);
    const out=surface(f.width*3,f.height*3);
    out.imageSmoothingEnabled=false;out.drawImage(ctx.canvas,0,0,out.canvas.width,out.canvas.height);
    if(!f.registered)annotate(out,r,'depth-guide');
    return png(out.canvas);
  });
  await optional('landmarks.png',async()=>{
    const image=await createImageBitmap(r.photo);
    try{
      const w=image.width,h=image.height,base=surface(w,h);
      base.drawImage(image,0,0);
      if(photoUV)await optional('trigger.png',async()=>{
        const ctx=surface(w,h);
        ctx.drawImage(image,0,0);
        ctx.beginPath();ctx.arc(photoUV[0]*w,photoUV[1]*h,8,0,Math.PI*2);
        ctx.lineWidth=4;ctx.strokeStyle='black';ctx.stroke();
        ctx.lineWidth=2;ctx.strokeStyle='#ffec32';ctx.stroke();
        return png(ctx.canvas);
      });
      if(f&&r.frame){
        for(const {side,camera} of f.registered?[{side:0,camera:f}]:cameras){
          const name=side===0?'xr':side<0?'left':'right';
          await optional('overlay-'+name+'.png',async()=>{
            const ctx=surface(w,h);ctx.drawImage(image,0,0);
            const layer=ctx.createImageData(w,h),z=new Float32Array(w*h).fill(Infinity);
            projectDepth(f,camera,(i,u,v,d)=>{
              const j=Math.floor(v*h)*w+Math.floor(u*w);
              if(z[j]<=d)return;
              z[j]=d;
              const edge=i%f.width>0&&Math.abs(f.mm[i-1]-f.mm[i])>100;
              layer.data[4*j]=edge?255:Math.max(0,255-d*75);
              layer.data[4*j+1]=edge?60:210;
              layer.data[4*j+2]=edge?50:Math.min(255,d*80);
              layer.data[4*j+3]=230;
            });
            const dots=surface(w,h);dots.putImageData(layer,0,0);ctx.drawImage(dots.canvas,0,0);
            annotate(ctx,r,'photo');
            return png(ctx.canvas);
          });
        }
      }
      annotate(base,r,'photo');return png(base.canvas);
    }finally{image.close();}
  });
  files['capture.json']=strToU8(JSON.stringify({version:1,timestamp:r.timestamp,verified:!!r.frame,frame:meta,
    context:r.context,diagnostics:r.diagnostics,trigger,sensor,room,warnings,attempts:r.attempts,
    lenses:cameras.map(({side,camera})=>({side,pose:camera.pose,projection:camera.projection})),
    format:'depth-mm.u16 is axial mm, LE, top left, zero missing. readback.bin precedes depth validation and row correction. Matrices column-major, XR meters, plan inches. Room meshes are local XYZ float32 with uint32 indices. Overlays show candidate reprojections. Labels are attempt.point (1-based).'},null,2));
  return files;
}

// One shot keeps its files at the top of the ZIP. Several get a folder each, oldest first.
export async function exportCaptures(records:readonly CaptureRecord[],report:string,progress?:(shot:number)=>void){
  const files:Record<string,Uint8Array>={};
  for(const [i,record] of records.entries()){
    progress?.(i+1);
    const folder=records.length>1?'shot-'+String(i+1).padStart(2,'0')+'/':'';
    for(const [name,data] of Object.entries(await archiveFiles(record,report))){
      if(folder&&name==='report.txt')files[name]=data;
      else files[folder+name]=data;
    }
  }
  files['questions.json']=strToU8(redactAISecrets(JSON.stringify(exchangeLog(records),null,2)));
  return new Blob([zipSync(files,{level:0}).slice().buffer],{type:'application/zip'});
}

export function exportCapture(r:CaptureRecord,report:string){
  return exportCaptures([r],report);
}
