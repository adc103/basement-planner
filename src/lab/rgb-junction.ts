import type { CornerFitTrace, MeasuredCorner } from './reconstruction/local-corner.js';
import type { Point } from './reconstruction/room-map.js';
import { project, type ImageView } from './wall-diagnostics.js';

/** Quest Camera2 exposes the sensor's native lens parameters, not the
 * resized video image's intrinsics. The 1280×960 Quest 3 image is a centered
 * crop of the 1728² calibrated sensor, rescaled to video width.
 * Do not apply this calibration to unrelated cameras. */
export function questCameraView(settings:Record<string,unknown>|null|undefined,head:number[],width:number,height:number):ImageView|null{
  const k=settings?.lensCalibration,r=settings?.lensRotation as {x:number;y:number;z:number;w:number}|undefined,t=settings?.lensTranslation as {x:number;y:number;z:number}|undefined;
  if(!Array.isArray(k)||k.length<5||!k.every(Number.isFinite)||!r||!t||![r.x,r.y,r.z,r.w,t.x,t.y,t.z].every(Number.isFinite)||head.length!==16)return null;
  // Restrict to the observed Quest 3 sensor profile, including skew.
  if(k[0]<1050||k[0]>1300||k[1]<1050||k[1]>1300||Math.abs(k[2]-864)>40||Math.abs(k[3]-864)>40||Math.abs(k[4])>1||Math.abs(width/height-4/3)>.01)return null;
  if(Math.abs(Math.hypot(r.x,r.y,r.z,r.w)-1)>.01||Math.hypot(t.x,t.y,t.z)>.2)return null;
  const {x,y,z,w}=r;
  // Android lensRotation maps device coordinates to CV camera coordinates.
  // Transpose it, then convert the CV axes (+Y down, +Z forward) to WebXR.
  const axes=[
    [1-2*(y*y+z*z),2*(x*y-z*w),2*(x*z+y*w)],
    [-2*(x*y+z*w),-(1-2*(x*x+z*z)),-2*(y*z-x*w)],
    [-2*(x*z-y*w),-2*(y*z+x*w),-(1-2*(x*x+y*y))],
  ];
  const pose:number[]=[];
  for(const a of axes)for(let i=0;i<4;i++)pose.push(i===3?0:head[i]*a[0]+head[4+i]*a[1]+head[8+i]*a[2]);
  for(let i=0;i<3;i++)pose.push(head[12+i]+head[i]*t.x+head[4+i]*t.y+head[8+i]*t.z);
  pose.push(1);
  const scale=width/1728,fx=k[0]*scale,fy=k[1]*scale,cx=width/2+(k[2]-864)*scale,cy=height/2+(k[3]-864)*scale;
  return {eye:'rgb',pose,projection:[2*fx/width,0,0,0,0,2*fy/height,0,0,1-2*cx/width,2*cy/height-1,-1,-1,0,0,-.2,0]};
}

/** One image ray intersects the independently measured horizontal ceiling.
 * The corner's depth is never taken from the blended depth pixel at the crease. */
export function onCeiling(view:ImageView,width:number,height:number,u:number,v:number,y:number):Point|null{
  const p=view.projection,m=view.pose;
  const x=(2*u/width-1+p[8])/p[0],z=(1-2*v/height+p[9])/p[5];
  const dx=m[0]*x+m[4]*z-m[8],dy=m[1]*x+m[5]*z-m[9],dz=m[2]*x+m[6]*z-m[10];
  const d=(y-m[13])/dy;
  if(!(dy>.025&&d>.15&&d<8))return null;
  return [m[12]+d*dx,y,m[14]+d*dz];
}
export interface Luma {width:number;height:number;data:Float32Array}
export interface RGBJunction {pixel:[number,number];point:Point;score:number;edges:[number,number,number,number]}
/** A small, aim-guided junction search. Three coherent image edges meet:
 * gravity-down through the wall-wall crease and two ceiling edges on opposite
 * sides. Reject the same line continuing upward. The measured ceiling gates
 * search distance in meters, so the top of a door cannot steal the corner.
 * Image is top-first grayscale at 640×480 (or proportional dimensions). */
export function rgbJunction(image:Luma,view:ImageView,aim:Point):RGBJunction|null{
  const {width:w,height:h,data}=image;
  const p=project(aim,view,w,h),below=project([aim[0],aim[1]-.25,aim[2]],view,w,h);
  if(!p||!below||p[0]<0||p[0]>=w||p[1]<0||p[1]>=h)return null;
  const len=Math.hypot(below[0]-p[0],below[1]-p[1]);if(len<1)return null;
  const dx=(below[0]-p[0])/len,dy=(below[1]-p[1])/len;
  const directions:[number,number][]=[[dx,dy],[-dx,-dy]];
  for(const sign of [1,-1])for(let angle=80;angle<=150;angle+=10){
    const a=angle*sign*Math.PI/180,c=Math.cos(a),s=Math.sin(a);
    directions.push([dx*c-dy*s,dx*s+dy*c]);
  }
  const sample=(x:number,y:number)=>{
    x=Math.max(0,Math.min(w-1.001,x));y=Math.max(0,Math.min(h-1.001,y));
    const c=Math.floor(x),r=Math.floor(y),u=x-c,v=y-r,k=r*w+c;
    return (data[k]*(1-u)+data[k+1]*u)*(1-v)+(data[k+w]*(1-u)+data[k+w+1]*u)*v;
  };
  const scale=w/640,step=Math.max(1,2*scale),radius=55*scale;
  const line=(x:number,y:number,v:[number,number])=>{
    let sum=0;const nx=v[1]*2.5*scale,ny=-v[0]*2.5*scale;
    for(let d=8;d<45;d+=5){
      const a=x+d*scale*v[0],b=y+d*scale*v[1];
      sum+=Math.max(-35,Math.min(35,sample(a+nx,b+ny)-sample(a-nx,b-ny)));
    }
    return Math.abs(sum/8);
  };
  let best:RGBJunction|null=null;
  for(let y=Math.max(15*scale,p[1]-radius);y<Math.min(h-15*scale,p[1]+radius);y+=step)
    for(let x=Math.max(15*scale,p[0]-radius);x<Math.min(w-15*scale,p[0]+radius);x+=step){
      const point=onCeiling(view,w,h,x,y,aim[1]);if(!point)continue;
      const distance=Math.hypot(point[0]-aim[0],point[2]-aim[2]);if(distance>.40)continue;
      const down=line(x,y,directions[0]),up=line(x,y,directions[1]);if(down<3||up>down*.6)continue;
      let left=0,right=0;
      for(let i=2;i<10;i++)left=Math.max(left,line(x,y,directions[i]));
      for(let i=10;i<18;i++)right=Math.max(right,line(x,y,directions[i]));
      const strong=Math.max(left,right),weak=Math.min(left,right);
      if(strong<3||weak<.6)continue;
      const score=2*Math.min(down,strong)+.4*(down+strong)+.6*weak-.9*up-5*distance-.006*Math.hypot(x-p[0],y-p[1])/scale;
      if(score>=10&&(!best||score>best.score))best={pixel:[x,y],point,score,edges:[down,strong,weak,up]};
    }
  return best;
}
/** Cheap separable binomial blur to suppress JPEG noise in the edge search. */
export function luma(rgba:Uint8ClampedArray,width:number,height:number):Luma{
  const gray=new Float32Array(width*height),tmp=new Float32Array(gray.length),data=new Float32Array(gray.length);
  for(let i=0;i<gray.length;i++)gray[i]=.299*rgba[4*i]+.587*rgba[4*i+1]+.114*rgba[4*i+2];
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    const i=y*width+x;tmp[i]=(gray[i]*6+4*(gray[y*width+Math.max(0,x-1)]+gray[y*width+Math.min(width-1,x+1)])+gray[y*width+Math.max(0,x-2)]+gray[y*width+Math.min(width-1,x+2)])/16;
  }
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    const i=y*width+x;data[i]=(tmp[i]*6+4*(tmp[Math.max(0,y-1)*width+x]+tmp[Math.min(height-1,y+1)*width+x])+tmp[Math.max(0,y-2)*width+x]+tmp[Math.min(height-1,y+2)*width+x])/16;
  }
  return {width,height,data};
}

/** Depth supplies the two observed face directions, but their biased fitted
 * offsets cannot move the optically observed junction. */
export function faceDirections(fit:CornerFitTrace|null,point:Point):MeasuredCorner['normals']|null{
  if(!fit)return null;
  const planes=fit.attempts.flatMap(a=>a.planes??[]).filter(p=>p.support>=35&&Math.abs(p.normal[0]*point[0]+p.normal[1]*point[2]-p.offset)<.24);
  let best:MeasuredCorner['normals']|null=null,score=0;
  for(let i=0;i<planes.length;i++)for(let j=i+1;j<planes.length;j++){
    const a=planes[i],b=planes[j];
    if(Math.abs(a.normal[0]*b.normal[0]+a.normal[1]*b.normal[1])>.7)continue;
    const residual=(p:typeof a)=>Math.abs(p.normal[0]*point[0]+p.normal[1]*point[2]-p.offset);
    const s=Math.min(a.support,b.support)/(1+5*(residual(a)+residual(b)));
    if(s>score){score=s;best=[a.normal,b.normal];}
  }
  return best;
}
/** A recent cluster, not the latest noisy photo. Require several agreeing
 * calibrated shutters and keep the result only while it is fresh. */
export class VisualCornerTrack {
  private samples:{at:number;point:Point;normals:MeasuredCorner['normals']}[]=[];
  private held:{at:number;corner:MeasuredCorner}|null=null;
  reset(){this.samples=[];this.held=null;}
  add(at:number,point:Point,normals:MeasuredCorner['normals']):MeasuredCorner|null{
    this.samples=this.samples.filter(s=>at-s.at<1600);
    this.samples.push({at,point,normals});
    const group=this.samples.filter(s=>Math.hypot(s.point[0]-point[0],s.point[1]-point[1],s.point[2]-point[2])<.10);
    if(group.length<3)return this.get(at);
    const med=(a:number[])=>a.sort((a,b)=>a-b)[Math.floor(a.length/2)];
    const center:Point=[med(group.map(s=>s.point[0])),med(group.map(s=>s.point[1])),med(group.map(s=>s.point[2]))];
    const distances=group.map(s=>Math.hypot(s.point[0]-center[0],s.point[1]-center[1],s.point[2]-center[2]));
    const spread=med(distances);if(spread>.035)return this.get(at);
    const corner:MeasuredCorner={point:center,spread,views:group.length,normals};
    this.held={at,corner};return corner;
  }
  get(at:number){return this.held&&at-this.held.at<1200?this.held.corner:null;}
}
