import { debugLog } from '../app/debug-report.js';

// Bound the wait even on browsers that defer worker startup. No idle
// toBlob fallback: the active session can keep that callback queued for seconds.
export async function photoJPEG(canvas:HTMLCanvasElement,signal:AbortSignal,quality=.8):Promise<Blob>{
  signal.throwIfAborted();
  let worker:Worker|undefined;
  let timeout:ReturnType<typeof setTimeout>|undefined;
  let cancel:(()=>void)|undefined;
  let finished=false;
  try{
    worker=new Worker(new URL('./photo-jpeg.worker.ts',import.meta.url),{type:'module'});
    const encoder=worker;
    const blob=await new Promise<Blob>((resolve,reject)=>{
      cancel=()=>reject(Error('Cancelled'));
      signal.addEventListener('abort',cancel,{once:true});
      timeout=setTimeout(()=>reject(Error('JPEG timeout')),450);
      encoder.onmessage=({data})=>data instanceof Blob&&data.size&&data.type==='image/jpeg'?resolve(data):reject(Error('Invalid JPEG'));
      encoder.onerror=event=>{event.preventDefault();reject(Error('JPEG worker failed'));};
      createImageBitmap(canvas).then(bitmap=>{
        if(finished||signal.aborted){bitmap.close();return;}
        try{encoder.postMessage({bitmap,quality},[bitmap]);}catch(e){bitmap.close();reject(e);}
      },reject);
    });
    signal.throwIfAborted();
    debugLog.live.photoEncoder='worker';
    return blob;
  }catch{
    signal.throwIfAborted();
    debugLog.live.photoEncoder='bounded fallback';
    const url=canvas.toDataURL('image/jpeg',quality);
    if(!url.startsWith('data:image/jpeg;base64,'))throw Error('JPEG unavailable');
    const bytes=atob(url.slice(url.indexOf(',')+1));
    const data=new Uint8Array(bytes.length);
    for(let i=0;i<data.length;i++)data[i]=bytes.charCodeAt(i);
    return new Blob([data],{type:'image/jpeg'});
  }finally{
    finished=true;
    clearTimeout(timeout);
    if(cancel)signal.removeEventListener('abort',cancel);
    worker?.terminate();
  }
}
