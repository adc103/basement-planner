import { RENDER_ORDER } from '../plan/surface-style.js';
import { BufferAttribute, BufferGeometry, Mesh, MeshBasicMaterial, PlaneGeometry, VideoTexture, SRGBColorSpace, Vector3, type Object3D } from '@iwsdk/core';

export const VIEWFINDER_DISTANCE=.85;
export const CAMERA_HORIZONTAL_FOV_DEG=90; // browser camera APIs do not expose calibrated lens intrinsics
export function viewfinderSize(videoWidth:number,videoHeight:number,horizontalFovDeg=CAMERA_HORIZONTAL_FOV_DEG,distance=VIEWFINDER_DISTANCE){
  const aspect=Number.isFinite(videoWidth/videoHeight)&&videoWidth>0&&videoHeight>0?videoWidth/videoHeight:16/9;
  const fov=Math.max(10,Math.min(150,horizontalFovDeg))*Math.PI/180;
  const width=2*distance*Math.tan(fov/2);
  return {width,height:width/aspect,aspect,verticalFovDeg:2*Math.atan(Math.tan(fov/2)/aspect)*180/Math.PI};
}
/** Live full-frame preview inside a head-locked frame; corner-only fallback before permission. */
export class CameraViewfinder {
  readonly mesh: Mesh<BufferGeometry, MeshBasicMaterial>;
  private readonly offset = new Vector3();
  private readonly videoMesh=new Mesh(new PlaneGeometry(.64,.4),new MeshBasicMaterial({depthTest:false,depthWrite:false,toneMapped:false,transparent:true}));
  private texture?:VideoTexture;
  private video?:HTMLVideoElement;
  private width=0;
  private height=0;
  private readonly defaultSize=viewfinderSize(16,9);
  constructor() {
    const vertices: number[] = [];
    const rect = (x: number, y: number, w: number, h: number) => {
      vertices.push(x,y,0,x+w,y,0,x+w,y+h,0,x,y,0,x+w,y+h,0,x,y+h,0);
    };
    const x = .32, y = .20, arm = .065, thickness = .003;
    for (const sx of [-1,1]) for (const sy of [-1,1]) {
      rect(sx < 0 ? -x : x-arm, sy < 0 ? -y : y-thickness, arm, thickness);
      rect(sx < 0 ? -x : x-thickness, sy < 0 ? -y : y-arm, thickness, arm);
    }
    const r = .003;
    for (let i = 0; i < 16; i++) {
      const a = i*Math.PI/8, b = (i+1)*Math.PI/8;
      vertices.push(0,0,0, r*Math.cos(a),r*Math.sin(a),0, r*Math.cos(b),r*Math.sin(b),0);
    }
    const geometry = new BufferGeometry().setAttribute('position', new BufferAttribute(new Float32Array(vertices), 3));
    this.mesh = new Mesh(geometry, new MeshBasicMaterial({ color: 0xa9f8e5, depthTest: false, depthWrite: false, transparent:true, opacity:.85 }));
    this.mesh.name = 'AI camera viewfinder';
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = RENDER_ORDER.cameraViewfinder;
    this.mesh.visible = false;
    this.videoMesh.name='AI live full camera frame';this.videoMesh.position.z=-.001;
    this.videoMesh.renderOrder=RENDER_ORDER.cameraViewfinder-1;this.videoMesh.frustumCulled=false;this.videoMesh.visible=false;
    this.mesh.add(this.videoMesh);
    this.resize(16,9);
  }

  private resize(width:number,height:number):void{
    this.width=width;this.height=height;
    const aspect=width>0&&height>0?width/height:this.defaultSize.aspect;
    this.mesh.scale.set(this.defaultSize.width/.64,this.defaultSize.width/aspect/.4,1);
  }
  setVideo(video?:HTMLVideoElement):void{
    this.texture?.dispose();this.texture=undefined;this.video=video;
    if(video){const texture=new VideoTexture(video);texture.colorSpace=SRGBColorSpace;this.texture=texture;}
    this.videoMesh.material.map=this.texture??null;this.videoMesh.material.needsUpdate=true;
    this.videoMesh.visible=!!video;this.resize(video?.videoWidth??16,video?.videoHeight??9);
  }
  update(head: Object3D, visible: boolean, flash: boolean): void {
    this.mesh.visible = visible;
    if (!visible) return;
    if(this.video&&(this.video.videoWidth!==this.width||this.video.videoHeight!==this.height))this.resize(this.video.videoWidth,this.video.videoHeight);
    head.getWorldQuaternion(this.mesh.quaternion);
    head.getWorldPosition(this.mesh.position);
    this.mesh.position.add(this.offset.set(0,0,-VIEWFINDER_DISTANCE).applyQuaternion(this.mesh.quaternion));
    this.mesh.material.color.setHex(flash ? 0xffffff : 0xa9f8e5);
    this.mesh.material.opacity = flash ? 1 : .85;
  }

  dispose(): void {
    this.setVideo(undefined);this.videoMesh.removeFromParent();this.videoMesh.geometry.dispose();this.videoMesh.material.dispose();
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}
