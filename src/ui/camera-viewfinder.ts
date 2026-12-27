import { RENDER_ORDER } from '../plan/surface-style.js';
import {
  CanvasTexture,
  BufferAttribute,
  BufferGeometry,
  Euler,
  Mesh,
  MeshBasicMaterial,
  PlaneGeometry,
  Quaternion,
  VideoTexture,
  SRGBColorSpace,
  Vector3,
  type Object3D,
} from '@iwsdk/core';
import { OneEuroFilter } from './one-euro.js';

export const VIEWFINDER_WIDTH = 0.24;
export const VIEWFINDER_HEIGHT = (VIEWFINDER_WIDTH * 9) / 16;
export const VIEWFINDER_DISTANCE = 0.55;
const BORDER = 0.002;
const MAX_PITCH = Math.PI / 3;

/** Fit the entire camera frame inside the fixed 16:9 monitor without cropping. */
export function viewfinderSize(videoWidth: number, videoHeight: number) {
  const aspect =
    videoWidth > 0 && videoHeight > 0 && Number.isFinite(videoWidth / videoHeight) ? videoWidth / videoHeight : 16 / 9;
  const width = Math.min(VIEWFINDER_WIDTH - 2 * BORDER, (VIEWFINDER_HEIGHT - 2 * BORDER) * aspect);
  return { width, height: width / aspect, aspect };
}

/** Compact hand-held monitor. Camera capture and head-gaze remain independent. */
export class CameraViewfinder {
  readonly mesh: Mesh<BufferGeometry, MeshBasicMaterial>;
  private readonly headPosition = new Vector3();
  private readonly headRotation = new Quaternion();
  private readonly headEuler = new Euler(0, 0, 0, 'YXZ');
  private readonly target = new Vector3();
  private readonly direction = new Vector3();
  private readonly angles = new Euler(0, 0, 0, 'YXZ');
  private readonly x = new OneEuroFilter(2.5, 6.5);
  private readonly y = new OneEuroFilter(2.5, 6.5);
  private readonly z = new OneEuroFilter(2.5, 6.5);
  private readonly yaw = new OneEuroFilter(3, 3);
  private readonly pitch = new OneEuroFilter(3, 3);
  private lastYaw = 0;
  private active = false;
  private usedGrip = false;
  private readonly corners:Mesh<BufferGeometry,MeshBasicMaterial>;
  private readonly sweep=new Mesh(new PlaneGeometry(1,.002),new MeshBasicMaterial({
    transparent:true,depthTest:false,depthWrite:false,toneMapped:false,color:0x71ffdf
  }));
  private readonly badge=new Mesh(new PlaneGeometry(.224,.033),new MeshBasicMaterial({
    transparent:true,depthTest:false,depthWrite:false,toneMapped:false
  }));
  private badgeCanvas?:HTMLCanvasElement;
  private painted='';
  private started=0;
  private captured=0;
  private lastPaint=0;
  private wasFlash=false;
  status='';
  private readonly videoMesh = new Mesh(
    new PlaneGeometry(1, 1),
    new MeshBasicMaterial({ depthTest: false, depthWrite: false, toneMapped: false, transparent: true }),
  );
  private texture?: VideoTexture;
  private video?: HTMLVideoElement;
  private width = 0;
  private height = 0;

  constructor() {
    const vertices: number[] = [];
    const rect = (x: number, y: number, w: number, h: number) => {
      vertices.push(x, y, 0, x + w, y, 0, x + w, y + h, 0, x, y, 0, x + w, y + h, 0, x, y + h, 0);
    };
    const x = VIEWFINDER_WIDTH / 2,
      y = VIEWFINDER_HEIGHT / 2;
    rect(-x, -y, 2 * x, BORDER);
    rect(-x, y - BORDER, 2 * x, BORDER);
    rect(-x, -y + BORDER, BORDER, 2 * y - 2 * BORDER);
    rect(x - BORDER, -y + BORDER, BORDER, 2 * y - 2 * BORDER);
    rect(-0.006, -0.0005, 0.012, 0.001);
    rect(-0.0005, -0.006, 0.001, 0.012);
    const geometry = new BufferGeometry().setAttribute('position', new BufferAttribute(new Float32Array(vertices), 3));
    this.mesh = new Mesh(
      geometry,
      new MeshBasicMaterial({
        color: 0xa9f8e5,
        depthTest: false,
        depthWrite: false,
        transparent: true,
        opacity: 0.85,
        toneMapped: false,
      }),
    );
    this.mesh.name = 'AI camera viewfinder';
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = RENDER_ORDER.cameraViewfinder;
    this.mesh.visible = false;
    this.videoMesh.name = 'AI live full camera frame';
    this.videoMesh.position.z = -0.001;
    this.videoMesh.renderOrder = RENDER_ORDER.cameraViewfinder - 1;
    this.videoMesh.frustumCulled = false;
    this.videoMesh.visible = false;
    // Parent all feedback to the same transform as the visible video.
    // The aperture indicates capture activity, never inferred object edges.
    vertices.length=0;
    for(const i of [-1,1])for(const j of [-1,1]){
      rect(i===1?.029:-.045,j===1?.042:-.045,.016,.003);
      rect(i===1?.042:-.045,j===1?.029:-.045,.003,.016);
    }
    this.corners=new Mesh(new BufferGeometry().setAttribute('position',new BufferAttribute(new Float32Array(vertices),3)),
      new MeshBasicMaterial({color:0x60ffda,transparent:true,depthTest:false,depthWrite:false,toneMapped:false}));
    this.corners.name='Camera focus corners';
    this.sweep.name='Camera scan sweep';
    this.badge.name='Camera measurement status';
    this.badge.visible=false;
    this.badge.position.y=-VIEWFINDER_HEIGHT/2-.018;
    for(const part of [this.corners,this.sweep,this.badge]){
      part.renderOrder=this.mesh.renderOrder+1;
      part.frustumCulled=false;
      part.position.z=.001;
    }
    this.corners.userData.draws=0;
    this.corners.onAfterRender=()=>{this.corners.userData.draws++;};
    this.mesh.add(this.videoMesh,this.corners,this.sweep,this.badge);
    this.resize(16, 9);
  }

  private resize(width: number, height: number): void {
    this.width = width;
    this.height = height;
    // This runs only when video metadata changes, never for ordinary frames.
    const aspect = width > 0 && height > 0 && Number.isFinite(width / height) ? width / height : 16 / 9;
    const w = Math.min(VIEWFINDER_WIDTH - 2 * BORDER, (VIEWFINDER_HEIGHT - 2 * BORDER) * aspect);
    this.videoMesh.scale.set(w, w / aspect, 1);
  }
  setVideo(video?: HTMLVideoElement): void {
    this.texture?.dispose();
    this.texture = undefined;
    this.video = video;
    if(video&&!this.badgeCanvas&&typeof document!=='undefined'){
      const canvas=document.createElement('canvas');
      canvas.width=768;canvas.height=112;
      if(canvas.getContext('2d')){
        this.badgeCanvas=canvas;
        const map=new CanvasTexture(canvas);
        map.colorSpace=SRGBColorSpace;
        this.badge.material.map=map;
        this.badge.material.needsUpdate=true;
      }
    }
    if (video) {
      const texture = new VideoTexture(video);
      texture.colorSpace = SRGBColorSpace;
      this.texture = texture;
    }
    this.videoMesh.material.map = this.texture ?? null;
    this.videoMesh.material.needsUpdate = true;
    this.videoMesh.visible = !!video;
    this.resize(video?.videoWidth ?? 16, video?.videoHeight ?? 9);
  }
  private animate(now:number,flash:boolean){
    if(!this.active){this.started=now;this.wasFlash=false;this.lastPaint=0;}
    if(flash&&!this.wasFlash)this.captured=now;
    const age=now-this.started;

    const shutter=Math.min(1,(now-this.captured)/180);
    const lock=1-Math.min(1,age/390);
    const scale=flash?1-.42*shutter:1-.08*lock*lock;
    // Bracket the uncropped video, including its letterboxed edges.
    this.corners.scale.set(scale*this.videoMesh.scale.x/.094,scale*this.videoMesh.scale.y/.094,1);
    this.corners.material.color.setHex(flash?0xffffff:0x60ffda);
    this.sweep.scale.x=this.videoMesh.scale.x*.96;
    this.sweep.visible=flash;
    const progress=shutter;
    this.sweep.position.y=(.5-progress)*this.videoMesh.scale.y;
    this.sweep.material.opacity=Math.sin(progress*Math.PI);
    this.videoMesh.material.opacity=flash?.42+.58*shutter:1;
    const label=this.status;
    this.badge.visible=!!label&&!flash&&label===this.painted;
    const canvas=this.badgeCanvas;
    if(canvas&&label&&!flash&&label!==this.painted&&(flash!==this.wasFlash||now-this.lastPaint>=125||!this.painted)){
      const ctx=canvas.getContext('2d')!;
      ctx.fillStyle='#071e28';ctx.fillRect(0,0,768,112);
      ctx.fillStyle='#63ffdc';ctx.fillRect(0,0,9,112);
      ctx.font='600 48px sans-serif';ctx.textAlign='center';ctx.textBaseline='middle';
      ctx.fillText(label,384,57,708);
      this.badge.material.map!.needsUpdate=true;
      this.badge.visible=true;
      this.painted=label;
      this.lastPaint=now;
    }
    this.wasFlash=flash;
  }
  update(head: Object3D, visible: boolean, flash: boolean, grip?: Object3D, delta = 1 / 72): void {
    this.mesh.visible = visible;
    if (!visible) {
      this.active = false;
      return;
    }
    if (this.video && (this.video.videoWidth !== this.width || this.video.videoHeight !== this.height))
      this.resize(this.video.videoWidth, this.video.videoHeight);
    head.getWorldPosition(this.headPosition);
    let tracked = false;
    if (grip) {
      grip.getWorldPosition(this.target);
      tracked = Number.isFinite(this.target.lengthSq()) && this.target.distanceToSquared(this.headPosition) > 0.08 ** 2;
    }
    if (tracked) this.target.y += 0.1;
    else {
      head.getWorldQuaternion(this.headRotation);
      this.headEuler.setFromQuaternion(this.headRotation, 'YXZ');
      // Yaw only: fallback stays below and to the right, even with head roll.
      const yaw = this.headEuler.y;
      this.target
        .set(
          0.23 * Math.cos(yaw) - VIEWFINDER_DISTANCE * Math.sin(yaw),
          -0.27,
          -0.23 * Math.sin(yaw) - VIEWFINDER_DISTANCE * Math.cos(yaw),
        )
        .add(this.headPosition);
    }
    this.animate(performance.now(),flash);
    const reset = !this.active || tracked !== this.usedGrip || this.target.distanceToSquared(this.mesh.position) > 0.25;
    this.active = true;
    this.usedGrip = tracked;
    const p = this.mesh.position;
    p.set(
      reset ? this.x.reset(this.target.x) : this.x.update(this.target.x, delta),
      reset ? this.y.reset(this.target.y) : this.y.update(this.target.y, delta),
      reset ? this.z.reset(this.target.z) : this.z.update(this.target.z, delta),
    );
    this.direction.subVectors(this.headPosition, p);
    let yaw = Math.atan2(this.direction.x, this.direction.z);
    if (!reset) yaw = this.lastYaw + Math.atan2(Math.sin(yaw - this.lastYaw), Math.cos(yaw - this.lastYaw));
    this.lastYaw = yaw;
    const pitch = Math.max(
      -MAX_PITCH,
      Math.min(MAX_PITCH, Math.atan2(-this.direction.y, Math.hypot(this.direction.x, this.direction.z))),
    );
    this.angles.set(
      reset ? this.pitch.reset(pitch) : this.pitch.update(pitch, delta),
      reset ? this.yaw.reset(yaw) : this.yaw.update(yaw, delta),
      0,
    );
    this.mesh.quaternion.setFromEuler(this.angles);
    this.mesh.material.color.setHex(flash ? 0xffffff : 0xa9f8e5);
    this.mesh.material.opacity = flash ? 1 : 0.85;
  }

  dispose(): void {
    this.setVideo(undefined);
    this.badge.material.map?.dispose();
    for(const part of [this.corners,this.sweep,this.badge]){
      part.removeFromParent();part.geometry.dispose();part.material.dispose();
    }
    this.videoMesh.removeFromParent();
    this.videoMesh.geometry.dispose();
    this.videoMesh.material.dispose();
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}
