import {boundaryEvidence,resolveBoundary} from './photo-boundary.js';
import {lenses,projectDepth} from './photo-path.js';
import {distance,project,reconstruct,type Frame,type UV} from './photo-measure.js';
import {INCH_M} from './units.js';

const round=(x:number)=>Math.round(x*10)/10||0;
type Sample={u:number;v:number;z:number};
export function inside(poly:UV[],x:number,y:number){
  let hit=false;
  for(let i=0,j=poly.length-1;i<poly.length;j=i++){
    const a=poly[i],b=poly[j];
    if((a[1]>y)!==(b[1]>y)&&x<(b[0]-a[0])*(y-a[1])/(b[1]-a[1])+a[0])hit=!hit;
  }
  return hit;
}

// Use distributed interior observations. Reject a sloping or split patch
// even when a single elevation happens to explain the central pixels.
function level(samples:Sample[],support=false){
  if(samples.length<(support?9:40))return;
  samples.sort((a,b)=>a.z-b.z);
  const z=samples[samples.length>>1].z;
  const inliers=samples.filter(p=>Math.abs(p.z-z)<(support?.65:1.1));
  if(inliers.length<samples.length*.72)return;
  for(const axis of ['u','v'] as const){
    const sorted=inliers.slice().sort((a,b)=>a[axis]-b[axis]);
    const n=Math.floor(sorted.length/4);
    let drift=0;
    for(let i=0;i<n;i++)drift+=sorted[i].z-sorted[sorted.length-1-i].z;
    if(Math.abs(drift)/n>(support?.55:.95))return;
  }
  return {z,inliers:inliers.length,total:samples.length};
}

function onPlane(camera:Frame,uv:UV,z:number){
  const eye=camera.pose[13]/INCH_M;
  const slope=reconstruct(camera,uv,1000).z-eye;
  const d=(z-eye)/slope;
  if(!(slope< -4&&d>.1&&d<15))return;
  return reconstruct(camera,uv,d*1000);
}

function estimate(f:Frame,camera:Frame,outline:UV[],support?:UV){
  const top:Sample[]=[],base:Sample[]=[];
  const minU=Math.min(...outline.map(p=>p[0])),maxU=Math.max(...outline.map(p=>p[0]));
  const minV=Math.min(...outline.map(p=>p[1])),maxV=Math.max(...outline.map(p=>p[1]));
  const aspect=camera.projection[0]/camera.projection[5];
  const p=f.projection,m=f.pose;
  projectDepth(f,camera,(i,u,v)=>{
    const foot=support&&((u-support[0])**2+((v-support[1])*aspect)**2<.021**2);
    if(!foot&&(u<minU||u>maxU||v<minV||v>maxV||!inside(outline,u,v)))return;
    const x=(2*(i%f.width+.5)/f.width-1+p[8])/p[0];
    const y=(1-2*(Math.floor(i/f.width)+.5)/f.height+p[9])/p[5];
    const z=(m[13]+(m[1]*x+m[5]*y-m[9])*f.mm[i]/1000)/INCH_M;
    if(foot)base.push({u,v,z});
    // Leave an inset at boundaries, including notches in concave outlines.
    const du=.07*(maxU-minU),dv=.07*(maxV-minV);
    if(inside(outline,u,v)&&inside(outline,u-du,v)&&inside(outline,u+du,v)&&
      inside(outline,u,v-dv)&&inside(outline,u,v+dv))top.push({u,v,z});
  });
  const surface=level(top);
  if(!surface)return;
  const points=outline.map(uv=>onPlane(camera,uv,surface.z));
  if(!points.every((q):q is NonNullable<typeof q>=>!!q&&!!project(f,q)))return;
  // Require nearby measurements on the same plane at each proposed vertex.
  for(const [u,v] of outline){
    if(!top.some(q=>Math.abs(q.z-surface.z)<1.1&&Math.hypot((q.u-u)/(maxU-minU),(q.v-v)/(maxV-minV))<.28))return;
  }
  const sides=points.map((q,i)=>distance(q,points[(i+1)%points.length]));
  let contact=level(base,true);
  if(contact&&support){
    const at=onPlane(camera,support,contact.z);
    // A different patch elsewhere in the room cannot establish the base.
    const close=at&&points.some((a,i)=>{
      const b=points[(i+1)%points.length],x=b.x-a.x,y=b.y-a.y;
      const t=Math.max(0,Math.min(1,((at.x-a.x)*x+(at.y-a.y)*y)/(x*x+y*y)));
      return Math.hypot(at.x-a.x-t*x,at.y-a.y-t*y)<6;
    });
    if(!close||surface.z-contact.z<1)contact=undefined;
  }
  return {surface,contact,sides,points};
}

// The outline provides visual boundaries, not verified depth edges.
// Heights are conditional on the caller identifying the support correctly.
export function measureSurface(f:Frame,outline:UV[],view:'photo'|'depth-guide',support?:UV,trace?:unknown[]){
  validateOutline(outline,support);
  const cameras=view==='photo'&&!f.registered?lenses(f).map(l=>l.camera):[f];
  if(!cameras.length)throw Error('No camera projection.');
  const fits=cameras.map(camera=>estimate(f,camera,outline,support));
  trace?.push({surfaceFits:fits});
  const [a,b]=fits;
  if(!a||fits.length>1&&(!b||Math.abs(a.surface.z-b.surface.z)>.75||
    a.sides.some((s,i)=>Math.abs(s-b.sides[i])>Math.max(.75,s*.04))))
    throw Error('No consistent level interior. Use individual points instead.');
  // Agreement on size alone does not establish where to draw the outline.
  let index=b?resolveBoundary(f,a.points,b.points,trace):0;
  // Not decisive. The right lens has matched as well or better on every Quest 3
  // capture checked, so take it when depth edges lean its way and meet at a
  // corner. Parallel edges alone leave the position free to slide.
  if(index===undefined){
    const left=boundaryEvidence(f,a.points),right=boundaryEvidence(f,b!.points);
    const cornered=right.scores.some((score,i)=>score>=5&&right.scores[(i+1)%right.scores.length]!>=5);
    if(cornered&&right.total>left.total)index=1;
  }
  const choice=index===0?a:index===1?b:undefined;
  const z=choice?.surface.z??(a.surface.z+b!.surface.z)/2;
  const contact=choice?choice.contact?.z:a.contact&&b?.contact&&Math.abs(a.contact.z-b.contact.z)<.75?
    (a.contact.z+b.contact.z)/2:undefined;
  return {points:choice?.points??[],placement:choice?'supported':'size only',
    topElevationIn:round(z),supportElevationIn:contact===undefined?null:round(contact),
    objectHeightIn:contact===undefined?null:round(z-contact),
    sideSpansIn:choice?choice.sides.map(round):a.sides.map((v,i)=>round((v+b!.sides[i])/2)),
    scope:'Estimates from the visual perimeter on a depth-supported level plane, including last to first. Elevations use virtual zero. Height requires the indicated surface to support the object. Null means unknown.'};
}

export function validateOutline(outline:UV[],support?:UV){
  if(outline.length<3||outline.length>16||[...outline,...(support?[support]:[])].some(p=>p.some(v=>!(v>0&&v<1))))
    throw Error('Use 3–16 visible perimeter points inside the image.');
  const turn=(a:UV,b:UV,c:UV)=>(b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]);
  for(let i=0;i<outline.length;i++)for(let j=i+1;j<outline.length;j++){
    const a=outline[i],b=outline[(i+1)%outline.length],c=outline[j],d=outline[(j+1)%outline.length];
    if((a[0]===c[0]&&a[1]===c[1])||(turn(a,b,c)*turn(a,b,d)<0&&turn(c,d,a)*turn(c,d,b)<0))
      throw Error('Use distinct perimeter points in order without crossing.');
  }
}
