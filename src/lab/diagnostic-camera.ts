import { readTexture } from '../capture/depth-readback.js';

interface XRCameraImage { width:number; height:number }
interface CameraBinding { getCameraImage?(camera:XRCameraImage):WebGLTexture|null }
export interface RGBImage {
  bytes:Uint8Array;
  source:'xr-camera'|'media-camera';
  registration:'xr-view'|'unknown';
  width:number; height:number;
  eye?:string; mediaTime?:number; videoFrame?:VideoFrameCallbackMetadata;
}
const CAMERA_WIDTH=1280;
/** A diagnostic shutter, not another estimator. No camera pixels leave the
 * device except in the explicitly downloaded recording. */
export class DiagnosticCamera {
  state='Waiting for camera';
  source:'xr-camera'|'media-camera'|null=null;
  settings:Record<string,unknown>|null=null;
  private video=document.createElement('video');
  private canvas=document.createElement('canvas');
  private stream:MediaStream|null=null;
  private stopped=false;
  private busy=false;
  private abort=new AbortController();
  private videoFrame:VideoFrameCallbackMetadata|undefined;
  private callback=0;
  rawCameraIssue:string|null=null;
  private watch=(_now:number,metadata:VideoFrameCallbackMetadata)=>{
    if(this.stopped)return;
    this.videoFrame=metadata;
    this.callback=this.video.requestVideoFrameCallback(this.watch);
  };
  get ready(){return !this.busy&&(this.source==='xr-camera'||this.video.readyState>=2&&this.video.videoWidth>0);}
  initialize(view:XRView,binding:CameraBinding|null){
    if(this.source||this.stopped)return;
    if(this.camera(view)&&binding?.getCameraImage){this.source='xr-camera';this.state='RGB ready';return;}
    this.source='media-camera';
    this.state='Allow camera access';
    void this.openMedia();
  }
  private camera(view:XRView){return (view as XRView&{camera?:XRCameraImage}).camera;}
  private async openMedia(){
    try{
      const stream=await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:'environment'},width:{ideal:1280},height:{ideal:960},aspectRatio:{ideal:4/3}},audio:false});
      if(this.stopped){stream.getTracks().forEach(t=>t.stop());return;}
      this.stream=stream;
      const track=stream.getVideoTracks()[0],{deviceId:_device,groupId:_group,...settings}=track.getSettings();
      this.settings={label:track.label,...settings};
      this.video.muted=true;this.video.playsInline=true;this.video.srcObject=stream;
      await this.video.play();
      if(this.stopped)return;
      this.state='RGB ready';
      if(this.video.requestVideoFrameCallback)this.callback=this.video.requestVideoFrameCallback(this.watch);
    }catch(e){if(!this.stopped)this.state='RGB unavailable: '+String(e);}
  }
  take(gl:WebGL2RenderingContext,view:XRView,binding:CameraBinding|null):Promise<RGBImage>|null{
    if(!this.ready||this.stopped)return null;
    this.busy=true;
    const finish=async():Promise<RGBImage>=>{
      const xr=this.source==='xr-camera',camera=this.camera(view);
      const nativeWidth=xr?camera?.width??0:this.video.videoWidth,nativeHeight=xr?camera?.height??0:this.video.videoHeight;
      if(!nativeWidth||!nativeHeight)throw Error('No RGB image dimensions');
      const width=Math.min(CAMERA_WIDTH,nativeWidth),height=Math.round(width*nativeHeight/nativeWidth);
      this.canvas.width=width;this.canvas.height=height;
      const context=this.canvas.getContext('2d')!;
      const mediaTime=xr?undefined:this.video.currentTime,videoFrame=xr?undefined:this.videoFrame;
      const eye=view.eye;
      if(xr){
        let texture:WebGLTexture|null|undefined;
        try{texture=camera&&binding?.getCameraImage?.(camera);}catch(e){this.rawCameraIssue=String(e);}
        if(!texture){this.rawCameraIssue??='WebXR camera returned no texture';this.source='media-camera';void this.openMedia();throw Error(this.rawCameraIssue);}
        this.settings={nativeWidth,nativeHeight};
        const rgba=await readTexture(gl,texture,width,height,this.abort.signal);
        context.putImageData(new ImageData(new Uint8ClampedArray(rgba),width,height),0,0);
      }else context.drawImage(this.video,0,0,width,height);
      const blob=await new Promise<Blob>((resolve,reject)=>this.canvas.toBlob(b=>b?resolve(b):reject(Error('RGB encoding failed')),'image/jpeg',.87));
      return {bytes:new Uint8Array(await blob.arrayBuffer()),source:xr?'xr-camera':'media-camera',registration:xr?'xr-view':'unknown',width,height,eye:xr?eye:undefined,mediaTime,videoFrame};
    };
    return finish().then(image=>{this.state='RGB ready';return image;}).catch(e=>{this.state='RGB capture error: '+String(e);throw e;}).finally(()=>{this.busy=false;});
  }
  stop(){
    this.stopped=true;this.abort.abort();
    if(this.callback)this.video.cancelVideoFrameCallback(this.callback);
    this.stream?.getTracks().forEach(t=>t.stop());this.video.srcObject=null;
  }
}
