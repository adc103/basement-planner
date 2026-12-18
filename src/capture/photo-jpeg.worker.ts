// Encoding on the window's idle queue can starve while immersive rendering is active.
self.onmessage=async ({data}:{data:{bitmap:ImageBitmap;quality:number}})=>{
  const {bitmap,quality}=data;
  try{
    const canvas=new OffscreenCanvas(bitmap.width,bitmap.height);
    const ctx=canvas.getContext('2d');
    if(!ctx)throw Error('No offscreen context');
    ctx.drawImage(bitmap,0,0);
    self.postMessage(await canvas.convertToBlob({type:'image/jpeg',quality}));
  }catch{self.postMessage(null);}
  finally{bitmap.close();}
};
export {};
