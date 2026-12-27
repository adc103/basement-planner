import type {fitLandmarks,GeometryInput,Landmarks} from '../core/landmark-fit.js';
import type {Frame} from '../core/photo-measure.js';
import {photoCamera} from '../core/photo-path.js';
import {photoPixels} from './code-runner.js';

type Fit=ReturnType<typeof fitLandmarks>;

// Send only numeric capture data. Live XR anchors are not structured-cloneable.
// The worker gets a copy of depth and owns the decoded image buffer.
export async function fitPhoto(frame:Frame,blob:Blob,marks:Landmarks,signal?:AbortSignal){
  signal?.throwIfAborted();
  const camera=frame.registered?frame:photoCamera(frame);
  if(!camera)throw Error('Missing camera calibration.');
  const pixels=await photoPixels(blob);
  if(!pixels)throw Error('Cannot decode the marked photo.');
  signal?.throwIfAborted();
  const {width,height,mm,projection,pose,transform,epoch,time,registered,floorIn}=frame;
  const data={width,height,mm,projection,pose,transform,epoch,time,registered,floorIn};
  const job:GeometryInput={...marks,...pixels,frame:data,lens:{...data,pose:camera.pose,projection:camera.projection}};
  const worker=new Worker(new URL('./landmarks.worker.ts',import.meta.url),{type:'module'});
  let timer:ReturnType<typeof setTimeout>|undefined;
  let abort: (()=>void)|undefined;
  try{
    return await new Promise<Fit>((resolve,reject)=>{
      const fail=()=>reject(Error('Local measurement failed.'));
      timer=setTimeout(fail,10000);
      abort=()=>reject(signal?.reason);
      signal?.addEventListener('abort',abort,{once:true});
      worker.onerror=fail;
      worker.onmessageerror=fail;
      worker.onmessage=({data})=>data.result?resolve(data.result):reject(Error(data.error));
      worker.postMessage(job,[pixels.rgba.buffer]);
    });
  }finally{
    clearTimeout(timer);
    if(abort)signal?.removeEventListener('abort',abort);
    worker.terminate();
  }
}
