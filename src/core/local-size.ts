import {measurementPath} from './measurement.js';
import {INCH_M} from './units.js';
import {distance,project,probe,type Frame,type UV} from './photo-measure.js';
import type {Anchor} from './aiSpatial.js';

const dot=(a:Anchor,b:Anchor)=>a.x*b.x+a.y*b.y+a.z*b.z;
const diff=(a:Anchor,b:Anchor)=>({x:a.x-b.x,y:a.y-b.y,z:a.z-b.z});
const cross=(a:Anchor,b:Anchor)=>({x:a.y*b.z-a.z*b.y,y:a.z*b.x-a.x*b.z,z:a.x*b.y-a.y*b.x});
const magnitude=(a:Anchor)=>Math.hypot(a.x,a.y,a.z);
function unit(a:Anchor){
  const d=magnitude(a);
  return {x:a.x/d,y:a.y/d,z:a.z/d};
}
const up={x:0,y:0,z:1};
const median=(v:number[])=>v.sort((a,b)=>a-b)[v.length>>1];

// Fit a tangent plane from a neighbourhood, avoiding noisy single-pixel normals.
function tangent(samples:Anchor[]){
  if(samples.length<20)return;
  let best=0,normal=up,seed=37;
  const pick=()=>samples[(seed=seed*16807%2147483647)%samples.length];
  for(let k=0;k<80;k++){
    const a=pick(),b=pick(),c=pick();
    const v=cross(diff(b,a),diff(c,a));
    if(k&&magnitude(v)<8)continue;
    const n=k?unit(v):up,h=dot(n,a);
    if(Math.abs(h)>1)continue;
    let score=0;
    for(const p of samples)score+=Math.max(0,1-Math.abs(dot(n,p)-h));
    if(score>best){best=score;normal=n;}
  }
  if(best<samples.length*.45)return;
  const level=median(samples.map(p=>p.z));
  if(Math.abs(normal.z)>.985||Math.abs(normal.z)>.93&&samples.filter(p=>Math.abs(p.z-level)<1).length>=samples.length*.75)normal=up;
  if(Math.abs(normal.z)<.06)normal=unit({...normal,z:0});
  return {normal,h:median(samples.map(p=>dot(p,normal)))};
}

export function localSize(f:Frame,seed:UV){
  const {point,support,cellWidthIn}=probe(f,seed);
  if(support<6||cellWidthIn>1.5)throw Error('Aim closer to the middle of a solid surface.');
  const {width:w,height:h,mm}=f;
  const start=Math.min(h-1,Math.floor(seed[1]*h))*w+Math.min(w-1,Math.floor(seed[0]*w));
  // Same axial projection as reconstruct(), with the pose and plan yaw
  // fixed for this frame. Reuse one point while visiting thousands of cells.
  const m=f.pose,k=f.projection,ct=Math.cos(f.transform.theta),st=Math.sin(f.transform.theta);
  const scratch={x:0,y:0,z:0};
  const round=(inches:number)=>Math.round(inches*100)/100;
  function at(i:number){
    const d=mm[i]/1000;
    const x=(2*(i%w+.5)/w-1+k[8])*d/k[0],y=(1-2*(Math.floor(i/w)+.5)/h+k[9])*d/k[5];
    const a=m[0]*x+m[4]*y-m[8]*d+m[12]-f.transform.tx;
    const b=m[2]*x+m[6]*y-m[10]*d+m[14]-f.transform.tz;
    scratch.x=round((ct*a+st*b)/INCH_M);scratch.y=round((-st*a+ct*b)/INCH_M);
    scratch.z=round((m[1]*x+m[5]*y-m[9]*d+m[13])/INCH_M);
    return scratch;
  }
  const samples:Anchor[]=[];
  const radius=Math.min(32,Math.ceil(8/cellWidthIn));
  const step=Math.max(1,Math.floor(radius/8));
  for(let y=-radius;y<=radius;y+=step)for(let x=-radius;x<=radius;x+=step){
    const i=start+y*w+x;
    if(!mm[i]||mm[i]>=15000||Math.abs(i%w-start%w)>radius)continue;
    const p=diff(at(i),point);
    if(magnitude(p)<=8)samples.push(p);
  }
  const plane=tangent(samples);
  if(!plane)throw Error('No stable face here. Aim at a flatter patch.');
  let n=plane.normal;
  let offset=plane.h;
  let u=unit(cross(Math.abs(n.z)>.9?{x:0,y:1,z:0}:up,n)),v=cross(n,u);
  const seen=new Uint8Array(mm.length),queue=new Int32Array(mm.length);
  const xs:number[]=[],ys:number[]=[],steps=[-1,1,-w,w];
  let count=1,edge=0,observed=0;
  // Two bounded passes. The first finds a patch, the second re-centres
  // the plane using the patch rather than a noisy hit near its edge.
  for(let pass=0;pass<2;pass++){
    count=1;edge=observed=0;seen.fill(0);xs.length=ys.length=0;
    queue[0]=start;seen[start]=1;
    for(let k=0;k<count;k++){
      const i=queue[k];
      if(i<w||i>=mm.length-w||i%w===0||i%w===w-1||count>40000)
        throw Error('Surface extends outside the view. Step back.');
      let border=false,valid=false;
      for(const step of steps){
        const j=i+step;
        if(!seen[j]){
          if(!mm[j]||mm[j]>=15000)seen[j]=2;
          else{
            const gap=dot(diff(at(j),point),n)-offset;
            if(Math.abs(gap)<=1.35&&Math.abs(mm[j]-mm[i])<90){seen[j]=1;queue[count++]=j;}
            else seen[j]=3;
          }
        }
        if(seen[j]!==1)border=true;
        if(seen[j]===3)valid=true;
      }
      if(border){
        const p=diff(at(i),point);
        xs.push(dot(p,u));ys.push(dot(p,v));edge++;
        if(valid)observed++;
      }
    }
    if(count<80||edge<20||observed<edge*.65)throw Error('Too little reliable edge depth. Try another angle.');
    if(pass===0&&n!==up){
      const patch:Anchor[]=[];
      for(let k=0;k<count;k+=Math.ceil(count/250))patch.push(diff(at(queue[k]),point));
      const refit=tangent(patch);
      if(!refit||Math.abs(dot(n,refit.normal))<.96)throw Error('Uncertain surface. Point closer to its center.');
      n=refit.normal;
      u=unit(cross(Math.abs(n.z)>.9?{x:0,y:1,z:0}:up,n));v=cross(n,u);
    }
    const levels:number[]=[];
    for(let k=0;k<count;k+=Math.ceil(count/400))levels.push(dot(diff(at(queue[k]),point),n));
    offset=median(levels);
    if(levels.filter(z=>Math.abs(z-offset)<.9).length<levels.length*.76)
      throw Error('Mixed surfaces. Aim near the middle.');
  }
  // A box bounds a visible patch. No assumption that the object fills it.
  let area=Infinity,c=1,s=0,l=0,r=0,b=0,t=0;
  for(let deg=0;deg<90;deg++){
    const a=Math.cos(deg*Math.PI/180),d=Math.sin(deg*Math.PI/180);
    let lo=Infinity,hi=-Infinity,min=Infinity,max=-Infinity;
    for(let i=0;i<edge;i++){
      const x=xs[i]*a+ys[i]*d,y=ys[i]*a-xs[i]*d;
      lo=Math.min(lo,x);hi=Math.max(hi,x);min=Math.min(min,y);max=Math.max(max,y);
    }
    if((hi-lo)*(max-min)<area){
      area=(hi-lo)*(max-min);c=a;s=d;l=lo;r=hi;b=min;t=max;
    }
  }
  // Drop isolated flying pixels only when enough edge samples remain.
  const trim=Math.floor(edge*.015);
  if(trim){
    const x=xs.map((a,i)=>a*c+ys[i]*s).sort((a,b)=>a-b);
    const y=ys.map((a,i)=>a*c-xs[i]*s).sort((a,b)=>a-b);
    l=x[trim];r=x[edge-1-trim];b=y[trim];t=y[edge-1-trim];
  }
  if(Math.min(r-l,t-b)<4)throw Error('Surface too small. Move closer.');
  function corner(x:number,y:number){
    const a=x*c-y*s,d=x*s+y*c;
    return {x:point.x+n.x*offset+u.x*a+v.x*d,y:point.y+n.y*offset+u.y*a+v.y*d,z:point.z+n.z*offset+u.z*a+v.z*d};
  }
  const corners=[corner(l,b),corner(r,b),corner(r,t),corner(l,t)];
  let base:number|undefined;
  if(n===up&&point.z+offset>4){
    // Look for an actual supporting patch just outside the footprint.
    // Require coverage along multiple sides. Never assume virtual zero.
    const ring:{z:number;side:number}[]=[];
    const stride=Math.max(2,Math.floor(Math.min(w,h)/72));
    for(let y=1;y<h;y+=stride)for(let x=1;x<w;x+=stride){
      const i=y*w+x;
      if(!mm[i]||mm[i]>=15000)continue;
      const p=at(i);
      const dx=p.x-point.x,dy=p.y-point.y,a=dx*c+dy*s,d=dy*c-dx*s;
      const gap=Math.max(l-a,a-r,b-d,d-t);
      if(gap>=1&&gap<=6&&p.z<corners[0].z-3)
        ring.push({z:p.z,side:gap===l-a?0:gap===a-r?1:gap===b-d?2:3});
    }
    if(ring.length>=24){
      const z=median(ring.map(p=>p.z)),votes=[0,0,0,0];
      for(const p of ring)if(Math.abs(p.z-z)<.75)votes[p.side]++;
      if(votes.filter(x=>x>=6).length>=2&&votes.reduce((a,b)=>a+b,0)>=ring.length*.75)base=z;
    }
  }
  return {corners,width:r-l,depth:t-b,count,base,normal:n};
}

export function sizeAtHit(f:Frame,hit:Anchor){
  const seed=project(f,hit);
  if(!seed||distance(probe(f,seed).point,hit)>2.5)throw Error('Pointer and depth disagree. Aim near the middle.');
  const {corners,base}=localSize(f,seed);
  const shape=measurementPath(corners,true,'fitted',base);
  if(!shape)throw Error('No stable bounds. Try another angle.');
  shape.bounds=true;
  return shape;
}
