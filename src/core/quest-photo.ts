import { project, reconstruct, type Frame, type UV } from './photo-measure.js';
import { measureTop } from './photo-rectangle.js';
import { INCH_M } from './units.js';

import {opticalPose,type QuestOptics} from './quest-optics.js';

export type QuestLens={viewer:number[];side:-1|0|1;optics?:QuestOptics};

// Approximate 4:3 Quest 3 RGB camera. These are search priors, never
// permission to read arbitrary photo pixels as depth samples.
// Camera2 dump github gist sudotman/652995df8c18c819d095ba0289dbb6f0
// Browser pitch cross-check github.com/maximekduval/quest-room-lab
export function rgbCamera(f:Frame,viewer:number[],side:number):Frame{
  const optics=f.quest?.optics;
  if(optics&&optics.side===side){
    const projection=f.projection.slice();
    [projection[0],projection[5],projection[8],projection[9]]=optics.projection;
    return {...f,projection,pose:opticalPose(viewer,optics)};
  }
  const pose=viewer.slice(),pitch=-11.45*Math.PI/180,c=Math.cos(pitch),s=Math.sin(pitch);
  for(let i=0;i<3;i++){
    pose[4+i]=c*viewer[4+i]+s*viewer[8+i];
    pose[8+i]=-s*viewer[4+i]+c*viewer[8+i];
    // WebXR looks down -Z. Origin is the viewer, not the left eye.
    pose[12+i]+=side*.03214*viewer[i]-.01737*viewer[4+i]-.06261*viewer[8+i];
  }
  const projection=f.projection.slice();
  projection[0]=2*868.31/1280;
  projection[5]=2*868.31/960;
  projection[8]=1-2*640.18/1280;
  projection[9]=2*482.07/960-1;
  return {...f,projection,pose};
}

// Intersect RGB rays with a trial horizontal plane, then project into
// the original sensor. Never fill holes or interpolate across depth edges.
function transfer(rgb:Frame,f:Frame,uv:UV,z:number){
  const eye=rgb.pose[13]/INCH_M;
  const mm=1000*(z-eye)/(reconstruct(rgb,uv,1000).z-eye);
  if(!(mm>0&&mm<15000))return;
  return project(f,reconstruct(rgb,uv,mm));
}

function interior(rgb:Frame,f:Frame,corners:UV[]){
  const heights:number[]=[];
  const eye=rgb.pose[13]/INCH_M;
  for(let i=2;i<=8;i++)for(let j=2;j<=8;j++){
    const u=i/10,v=j/10;
    const axis=(k:number)=>(1-v)*((1-u)*corners[0][k]+u*corners[1][k])+v*((1-u)*corners[3][k]+u*corners[2][k]);
    const uv:UV=[axis(0),axis(1)];
    // Iterate to account for translation between the lenses.
    let z=eye*.45;
    for(let pass=0;pass<3;pass++){
      const at=transfer(rgb,f,uv,z);
      if(!at)break;
      const x=Math.floor(at[0]*f.width),y=Math.floor(at[1]*f.height);
      if(x>=f.width||y>=f.height)break;
      const d=f.mm[y*f.width+x];
      if(!d||d>=15000)break;
      z=reconstruct(f,[(x+.5)/f.width,(y+.5)/f.height],d).z;
      if(pass===2&&z>=4&&z<eye-6)heights.push(z);
    }
  }
  heights.sort((a,b)=>a-b);
  const z=heights[Math.floor(heights.length/2)];
  if(heights.filter(h=>Math.abs(h-z)<=1.25).length>=26)return z;
}

export function questTable(f:Frame,corners:UV[],trace?:unknown[]){
  const lens=f.quest;
  if(!lens||f.registered||corners.length!==4||corners.some(p=>p.some(v=>!(v>0&&v<1))))
    throw Error('Need four visible Quest photo corners.');
  const side=lens.side||1;
  const rgb=rgbCamera(f,lens.viewer,side);
  const reject=()=>Error('Photo outline lacks matching depth edges. Measure individual sides with points or try the depth guide.');
  const z=interior(rgb,f,corners);
  const check:Record<string,unknown>={side,elevationIn:z};
  trace?.push(check);
  if(z===undefined){check.reason='No common height';throw reject();}
  const rays=corners.map(p=>transfer(rgb,f,p,z));
  check.depthCoordinates=rays;
  if(!rays.every((p):p is UV=>!!p)){check.reason='Outside depth';throw reject();}
  try{
    // Physical edge search refines all four sides on this exposure.
    const top=measureTop(f,rays);
    check.refined=top;
    if(Math.abs(top.elevationIn-z)>1.5){check.reason='Height mismatch';throw reject();}
    const errors=top.corners.map((p,i)=>{
      const q=project(rgb,p);
      return q?Math.hypot(q[0]-corners[i]![0],.75*(q[1]-corners[i]![1])):Infinity;
    });
    const error=Math.sqrt(errors.reduce((sum,n)=>sum+n*n,0)/4);
    check.errors=errors;
    if(!(error<=.032&&Math.max(...errors)<=.05)){check.reason='Reprojection mismatch';throw reject();}
    return {...top,outlineRmsPercent:Math.round(error*1000)/10};
  }catch(e){check.reason??=String(e);throw reject();}
}

// Bound video latency error without assuming that a video presentation
// timestamp is an exposure timestamp. Only record while previewing.
export class ShutterMotion{
  private history=new Float64Array(96*17); // over 1 s at 90 Hz
  private next=0;
  reset(){this.history.fill(0);this.next=0;}
  record(m:ArrayLike<number>,now:number){
    const k=this.next;
    this.history[k]=now;
    for(let i=0;i<16;i++)this.history[k+1+i]=m[i];
    this.next=(k+17)%this.history.length;
  }
  /** The recorded head matrix closest to a time, if one is within 30 ms of it. */
  at(time:number){
    const h=this.history;
    let best=-1,gap=30;
    for(let k=0;k<h.length;k+=17){
      const d=Math.abs(h[k]-time);
      if(h[k]&&d<=gap){best=k;gap=d;}
    }
    return best<0?undefined:Array.from(h.subarray(best+1,best+17));
  }
  /** Saved with a capture so the camera delay can be checked afterwards. */
  trail(now:number){
    const h=this.history,out:number[][]=[];
    for(let k=0;k<h.length;k+=17)if(h[k])out.push([Math.round(now-h[k]),...Array.from(h.subarray(k+1,k+17),v=>Math.round(v*1e5)/1e5)]);
    return out.sort((a,b)=>a[0]!-b[0]!);
  }
  stable(now:number){
    const h=this.history,last=(this.next+h.length-17)%h.length;
    if(!h[last]||now-h[last]>50)return false;
    let covered=false;
    for(let k=0;k<h.length;k+=17){
      if(!h[k]||now-h[k]>160)continue;
      if(now-h[k]>=95)covered=true;
      let angle=0,translation=0;
      for(let i=0;i<12;i++)angle+=(h[k+1+i]-h[last+1+i])**2;
      for(let i=12;i<15;i++)translation+=(h[k+1+i]-h[last+1+i])**2;
      if(!(angle<.00061&&translation<.000225))return false;
    }
    return covered;
  }
}

// The camera image is older than the pose read at the shutter. Carry the head's
// movement since the frame was captured over to the viewer pose. Matrices are
// column-major rigid transforms; `now` and `then` share one space, which may
// differ from the viewer's.
export function viewerAt(viewer:ArrayLike<number>,now:ArrayLike<number>,then:ArrayLike<number>){
  const mul=(a:ArrayLike<number>,b:ArrayLike<number>)=>Array.from({length:16},(_,i)=>{
    let v=0;
    for(let k=0;k<4;k++)v+=a[k*4+i%4]!*b[i-i%4+k]!;
    return v;
  });
  const dot=(c:number)=>-(now[c*4]!*now[12]!+now[c*4+1]!*now[13]!+now[c*4+2]!*now[14]!);
  const inverse=[now[0]!,now[4]!,now[8]!,0,now[1]!,now[5]!,now[9]!,0,now[2]!,now[6]!,now[10]!,0,dot(0),dot(1),dot(2),1];
  return mul(viewer,mul(inverse,then));
}

export function questProfile(agent:string,label:string,facing:string|undefined,width:number,height:number){
  if(!/Quest|OculusBrowser/i.test(agent)||/Quest[ _]?(?:2|Pro|3S)\b/i.test(agent)||
    /avatar|selfie|front/i.test(label)||facing==='user'||
    !(facing==='environment'||/back|environment|passthrough/i.test(label))||
    !((width===1280&&height===960)||(width===640&&height===480)))return;
  const side:-1|0|1=/left/i.test(label)?-1:/right/i.test(label)?1:0;
  return side;
}
