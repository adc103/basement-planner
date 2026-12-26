import {appContext} from '../app/context.js';
import {roomState} from '../app/plan-space.js';
import {worldToPlan} from '../core/alignment.js';
import {INCH_M} from '../core/units.js';
import {surfaceProbe} from '../tools/surface-probe.js';
import {spatialFrame} from '../capture/spatial-frame.js';
import {compareDepth,type PressHit} from '../core/press-depth.js';
import type {WebGLRenderer} from '@iwsdk/core';
import {readOptics,type QuestOptics} from '../core/quest-optics.js';
import {rememberCapture,type CaptureEvidence} from '../capture/photo-diagnostics.js';
import { questProfile, ShutterMotion, viewerAt } from '../core/quest-photo.js';
import { depthGuide } from '../capture/depth-guide.js';
import { debugLog } from '../app/debug-report.js';
import type { Object3D, XRInputManager } from '@iwsdk/core';
import { captureService } from '../capture/capture-service.js';
import { feedback } from '../input/feedback.js';
import { RightSelectTracker } from '../input/right-select.js';
import type { AIPhotoContext } from '../core/aiContext.js';
import { CameraViewfinder } from './camera-viewfinder.js';
import { disposeWorkspacePhoto, makeWorkspacePhoto, type WorkspacePhoto } from './workspace-photos.js';

/** How one shutter press ended. current is false when the camera was closed meanwhile. */
export type Shot = { photo?: WorkspacePhoto; current: boolean };

/**
 * The workspace camera: the viewfinder on the right hand, its live preview,
 * the shutter (a right select released off the UI) and taking the photo with
 * the head pose of the frame. What to do with the photo is the workspace's.
 */
export class WorkspaceCamera {
  readonly viewfinder = new CameraViewfinder();
  /** Whether the camera tool is on, as last seen by the workspace. */
  mode = false;
  private readonly motion=new ShutterMotion();
  private readonly shutter = new RightSelectTracker();
  private flashUntil = 0;
  private request: AbortController | null = null;
  private preview?: AbortController;
  private video?: HTMLVideoElement;
  /** When the camera captured the newest video frame, if the browser says. */
  private capturedAt?: number;
  private press?:PressHit;
  private renderer?:WebGLRenderer;
  private readonly onPress=()=>{if(this.renderer)this.startPress(this.renderer);};
  private pressRead?:AbortController;

  private clearPress(){
    this.pressRead?.abort();
    this.pressRead=undefined;
    this.press=undefined;
  }

  private startPress(renderer:WebGLRenderer){
    this.clearPress();
    if(this.request||!surfaceProbe.hit||!roomState.ready)return;
    const transform={...appContext().transform},p=surfaceProbe.p;
    const hit:PressHit={atMs:performance.now(),epoch:roomState.alignmentEpoch,
      point:{...worldToPlan(transform,p),z:p.y/INCH_M},worldM:p.toArray(),normal:surfaceProbe.n.toArray()};
    this.press=hit;
    const controller=this.pressRead=new AbortController();
    // Submit the depth read on this XR frame, before the select release.
    // Only the small patch is retained. No camera image or AI request.
    void spatialFrame(renderer,transform,undefined,controller.signal,false)
      .then(shot=>{hit.pressDepth=compareDepth(hit,shot?.frame);})
      .catch(()=>{hit.pressDepth=compareDepth(hit);});
  }
  private previewReady?: Promise<HTMLVideoElement | undefined>;

  /** A photo is being taken. */
  get busy(): boolean {
    return !!this.request;
  }

  /** Start the live preview in the viewfinder. */
  open(): void {
    this.shutter.reset();
    this.clearPress();
    this.flashUntil = 0;
    this.viewfinder.status='';
    this.stopPreview();
    const preview = (this.preview = new AbortController());
    this.previewReady = captureService
      .openPhotoPreview(preview.signal)
      .then((video) => {
        if (preview.signal.aborted || this.preview !== preview) return undefined;
        this.video = video;
        this.viewfinder.setVideo(video);
        const watch = (_: number, frame: VideoFrameCallbackMetadata) => {
          if (this.video !== video) return;
          this.capturedAt = frame.captureTime;
          video.requestVideoFrameCallback(watch);
        };
        video.requestVideoFrameCallback?.(watch);
        return video;
      })
      .catch(() => undefined);
  }

  stopPreview(): void {
    this.motion.reset();
    this.preview?.abort();
    this.preview = undefined;
    this.video = undefined;
    this.capturedAt = undefined;
    this.previewReady = undefined;
    this.viewfinder.setVideo(undefined);
  }

  /** Drop a photo in progress, if any. */
  abortShot(): void {
    this.request?.abort();
    this.request = null;
  }

  /** Close everything: preview, any photo in progress, the shutter and the viewfinder. */
  cancel(): void {
    this.stopPreview();
    this.abortShot();
    this.shutter.reset();
    this.clearPress();
    this.viewfinder.mesh.visible = false;
  }

  resetShutter(): void {
    this.shutter.reset();
    this.clearPress();
  }

  hide(head: Object3D): void {
    this.viewfinder.update(head, false, false);
  }

  /**
   * Draw the viewfinder (on the right grip when it is tracked) and watch the
   * shutter. True when it was pressed and released off the UI.
   */
  update(
    head: Object3D,
    grip: Object3D | undefined,
    delta: number,
    input: XRInputManager,
    session: XRSession | null,
    renderer?: WebGLRenderer,
  ): boolean {
    this.motion.record(head.matrixWorld.elements,performance.now());
    this.viewfinder.update(head, true, performance.now() < this.flashUntil, grip, delta);
    this.renderer=renderer;
    const event = this.shutter.update(input, session, this.onPress);
    if(event&&(event.pressedUi||this.request))this.clearPress();
    return !!event && !event.pressedUi && !this.request;
  }

  /**
   * Take a photo. context is read again at the camera frame, so the photo
   * carries the head pose it was taken with; annotate draws on the frame.
   */
  async take(context: () => AIPhotoContext | undefined, annotate: (ctx: CanvasRenderingContext2D) => void,
    snapshot?: (at:AIPhotoContext, signal:AbortSignal,side?:-1|0|1,evidence?:CaptureEvidence)=>Promise<import('../capture/spatial-frame.js').Snapshot|undefined>): Promise<Shot> {
    const request = new AbortController();
    this.request = request;
    feedback.emit('shutter');
    const start=performance.now(),live=debugLog.live;
    this.flashUntil = start + 180;
    let frame:HTMLCanvasElement|undefined;
    const evidence:CaptureEvidence={press:this.press};
    this.press=undefined;
    this.pressRead=undefined;
    let original:HTMLCanvasElement|undefined;
    const timestamp=new Date().toISOString();
    let drawn=start;
    live.photoOverlayDraws=this.viewfinder.mesh.getObjectByName('Camera focus corners')?.userData.draws??0;
    live.photoOverlayLabel=this.viewfinder.status||'aim';
    live.photoWaitMs=live.photoContextMs=live.photoEncodeMs=live.photoThumbMs=live.photoTotalMs=0;
    let photo: WorkspacePhoto | undefined;
    let spatial:ReturnType<NonNullable<typeof snapshot>>|undefined;
    let headNow:number[]|undefined,headThen:number[]|undefined;
    let trail:number[][]|undefined;
    let optics:QuestOptics|undefined;
    let taken: WorkspacePhoto | undefined;
    try {
      let at: AIPhotoContext | undefined;
      const video = this.video ?? (await this.previewReady);
      request.signal.throwIfAborted();
      live.photoWaitMs=Math.round(performance.now()-start);
      const blob = await captureService.takePhoto(
        request.signal,
        (ctx) => {
          const begin=performance.now();
          frame=ctx.canvas;
          at = context();
          if (at) at.framePixels=[ctx.canvas.width,ctx.canvas.height];
          annotate(ctx);
          let side:-1|0|1|undefined;
          live.photoQuest='unsupported stream';
          try{
            const track=(video?.srcObject as MediaStream|null)?.getVideoTracks()[0];
            if(video&&track){
              const settings=track.getSettings();
              side=questProfile(navigator.userAgent,track.label,settings.facingMode,video.videoWidth,video.videoHeight);
              if(side!==undefined){
                optics=readOptics(settings,video.videoWidth,video.videoHeight,side);
                side=optics?.side;
                if(!this.motion.stable(begin)){
                  live.photoQuest='hold still';
                  side=undefined;
                }else live.photoQuest=optics?'track optics '+side:'calibration unavailable';
              }
            }
          }catch{side=undefined;optics=undefined;live.photoQuest='calibration unavailable';}
          // Read the poses now: the preview history keeps moving during encoding.
          const lag=this.capturedAt===undefined?NaN:begin-this.capturedAt;
          const known=lag>=0&&lag<=500;
          headNow=this.motion.at(begin);
          headThen=known?this.motion.at(this.capturedAt!):undefined;
          trail=this.motion.trail(begin);
          live.photoLagMs=known?Math.round(lag):'unavailable';
          evidence.optics=optics;
          if(at)spatial=snapshot?.(at,request.signal,side,evidence);
          // Same task and video frame, before any asynchronous encoding.
          if(video&&video.videoWidth*video.videoHeight<=4000000)try{
            const raw=document.createElement('canvas');
            raw.width=video.videoWidth;raw.height=video.videoHeight;
            const dst=raw.getContext('2d');
            if(dst){dst.drawImage(video,0,0);original=raw;}
          }catch{ /* Preserve the AI JPEG if the full frame is unavailable. */ }
          drawn=performance.now();
          live.photoContextMs=Math.round(drawn-begin);
        },
        video,
      );
      request.signal.throwIfAborted();
      live.photoEncodeMs=Math.round(performance.now()-drawn);
      const captured=await spatial;
      request.signal.throwIfAborted();
      const quest=captured?.frame?.quest;
      if(quest&&headNow&&headThen)quest.viewer=viewerAt(quest.viewer,headNow,headThen);
      if(evidence.sensor)Object.assign(evidence.sensor,{trail,optics});
      const thumb=performance.now();
      photo = await makeWorkspacePhoto(captured?.image??blob, at, request.signal,captured?.image?undefined:frame);
      live.photoThumbMs=Math.round(performance.now()-thumb);
      photo.frame=captured?.frame;
      if(photo.frame&&!photo.frame.registered&&at?.depthView)
        photo.guide=await depthGuide(photo.frame,request.signal);
      // Let the flash finish before the photo shows up.
      const remaining = this.flashUntil - performance.now();
      if (remaining > 0) await new Promise((resolve) => setTimeout(resolve, remaining));
      request.signal.throwIfAborted();
      if(this.request===request)rememberCapture({timestamp,photo:photo.blob,guide:photo.guide,context:at,
        frame:photo.frame,evidence,original,attempts:[],diagnostics:Object.fromEntries(Object.entries(live).filter(([k])=>k.startsWith('photo')))});
      taken = photo;
      photo = undefined;
    } catch {
      // No photo: aborted, or the browser gave no frame.
    } finally {
      live.photoTotalMs=Math.round(performance.now()-start);
      if (photo) disposeWorkspacePhoto(photo);
    }
    const current = this.request === request;
    if (current) {
      this.stopPreview();
      this.request = null;
      this.mode = false;
      this.shutter.reset();
      this.clearPress();
      this.viewfinder.mesh.visible = false;
    }
    return { photo: taken, current };
  }

  dispose(): void {
    this.clearPress();
    this.viewfinder.dispose();
  }
}
