import {fitLandmarks,type GeometryInput} from '../core/landmark-fit.js';

self.onmessage=(event: MessageEvent<GeometryInput>)=>{
  try { self.postMessage({result:fitLandmarks(event.data)}); }
  catch(error){ self.postMessage({error:error instanceof Error?error.message:'Could not fit the marked object.'}); }
};
