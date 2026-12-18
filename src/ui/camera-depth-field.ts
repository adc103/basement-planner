import { BufferAttribute, BufferGeometry, Matrix4, Points, ShaderMaterial,
  type Texture, type WebGLRenderer } from '@iwsdk/core';

// One field shared by both eyes. The Quest depth array stores hardware
// window depth with bottom-left origin. Select the left layer once and
// reproject its samples into BOTH eyes instead of drawing two HUD grids.
const vertex = `
uniform highp sampler2DArray roomDepth;
uniform mat4 sourcePose;
uniform mat4 sourceProjection;
uniform mat4 sourceInverse;
uniform float layer;
uniform float nearClip;
uniform float invFar;
uniform float time;
varying float brightness;

vec3 observed(vec2 uv) {
  float z=textureLod(roomDepth,vec3(uv,layer),0.).r;
  if(!(z>0. && z<1.))return vec3(0.);
  float d=1./((1.-z)/nearClip+z*invFar);
  vec4 ray=sourceInverse*vec4(uv*2.-1.,0.,1.);
  return ray.xyz*(-d/ray.z);
}
void main(){
  gl_Position=vec4(2.,2.,2.,1.);
  gl_PointSize=1.;
  brightness=0.;
  vec3 p=observed(position.xy);
  if(-p.z<.22 || -p.z>7.)return;
  vec3 world=(sourcePose*vec4(p,1.)).xyz;
  // Snap the sampling ray to a nearby room-fixed lattice. Re-sample
  // the actual surface there and reject rays that cross an edge.
  vec3 grid=floor(world/.045+.5)*.045;
  vec3 local=transpose(mat3(sourcePose))*(grid-sourcePose[3].xyz);
  vec4 clip=sourceProjection*vec4(local,1.);
  vec2 uv=.5+.5*clip.xy/clip.w;
  if(any(lessThan(uv,vec2(0.)))||any(greaterThan(uv,vec2(1.))))return;
  vec3 hit=observed(uv);
  if(hit.z>=0. || abs(hit.z-local.z)>.055)return;
  vec4 point=sourcePose*vec4(hit,1.);
  gl_Position=projectionMatrix*viewMatrix*point;
  gl_PointSize=clamp(7./max(.25,-hit.z),2.4,7.);
  float wave=abs(fract(point.y*.33-time*.36)-.5);
  brightness=(.44+.45*(1.-smoothstep(.0,.13,wave)))*smoothstep(0.,.25,time);
}`;

const fragment = `
varying float brightness;
void main(){
  float r=length(gl_PointCoord-.5);
  if(r>.5)discard;
  gl_FragColor=vec4(.29,1.,.84,brightness*(1.-smoothstep(.27,.5,r)));
}`;

const SIDE=96;
function samples(){
  const data=new Float32Array(SIDE*SIDE*3);
  for(let i=0;i<SIDE*SIDE;i++){
    data[3*i]=(i%SIDE+.5)/SIDE;
    data[3*i+1]=(Math.floor(i/SIDE)+.5)/SIDE;
  }
  return new BufferGeometry().setAttribute('position',new BufferAttribute(data,3));
}

type DepthInfo={textureType?:string;imageIndex?:number;rawValueToMeters:number;depthNear?:number;depthFar?:number};
type Binding={getDepthInformation?:(view:XRView)=>DepthInfo|null};

export class CameraDepthField {
  private readonly uniforms={
    roomDepth:{value:null as Texture|null},sourcePose:{value:new Matrix4()},
    sourceProjection:{value:new Matrix4()},sourceInverse:{value:new Matrix4()},
    nearClip:{value:.1},invFar:{value:0},layer:{value:0},time:{value:0}
  };
  readonly points=new Points(samples(),new ShaderMaterial({
    uniforms:this.uniforms,vertexShader:vertex,fragmentShader:fragment,
    transparent:true,depthWrite:false,depthTest:true,toneMapped:false
  }));
  draws=0;
  status='inactive';
  private start=0;
  private retry=0;
  constructor(){
    this.points.name='Live camera depth field';
    this.points.visible=false;
    this.points.frustumCulled=false;
    this.points.onAfterRender=()=>{this.draws++;};
  }
  hide(){
    this.points.visible=false;
    this.uniforms.roomDepth.value=null;
    this.retry=0;
    this.status='inactive';
  }
  update(renderer:WebGLRenderer,now:number){
    const xr=renderer.xr,session=xr.getSession(),eye=xr.getCamera().cameras[0];
    const texture=xr.getDepthTexture?.();
    if(!eye||!texture||session?.depthUsage!=='gpu-optimized'||session.depthDataFormat!=='unsigned-short'){
      this.hide();
      this.status='no Quest GPU depth';
      return;
    }
    const u=this.uniforms;
    if(texture!==u.roomDepth.value){
      if(now<this.retry)return;
      this.hide();
      this.retry=now+500;
      this.status='waiting for depth array';
      try{
        const ref=xr.getReferenceSpace(),frame=xr.getFrame();
        const view=ref&&frame?.getViewerPose(ref)?.views[0];
        if(!view)return;
        const info=(xr.getBinding() as unknown as Binding|null)?.getDepthInformation?.(view);
        if(info?.textureType!=='texture-array'||info.rawValueToMeters!==1)return;
        const near=info.depthNear??session.renderState.depthNear,far=info.depthFar??session.renderState.depthFar;
        if(!(near>0&&far>near))return;
        u.nearClip.value=near;u.invFar.value=1/far;u.layer.value=info.imageIndex??0;
        u.roomDepth.value=texture;
        this.start=now;
      }catch{return;}
    }
    // Reference the camera matrices updated by XR immediately before draw.
    u.sourcePose.value=eye.matrixWorld;
    u.sourceProjection.value=eye.projectionMatrix;
    u.sourceInverse.value=eye.projectionMatrixInverse;
    u.time.value=(now-this.start)/1000;
    this.points.visible=true;
    this.status='live 96x96';
  }
  dispose(){
    this.hide();
    this.points.removeFromParent();
    this.points.geometry.dispose();
    this.points.material.dispose();
  }
}
