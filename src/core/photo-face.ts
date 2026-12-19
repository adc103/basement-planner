
import {distance,project,reconstruct,type Frame,type UV} from './photo-measure.js';
import {lenses,projectDepth} from './photo-path.js';
import {inside,validateOutline} from './photo-surface.js';

// Any planar face has affine inverse axial depth in image coordinates.
// Fit in the actual image projection, never assume horizontal or rectangular.
type Hit={x:number;y:number;d:number};
type Model={x:number;y:number;c:number};
function fit(hits:Hit[]):Model|undefined{
  let x=0,y=0,z=0,xx=0,yy=0,xy=0,xz=0,yz=0;
  for(const p of hits){
    x+=p.x;y+=p.y;z+=1/p.d;xx+=p.x*p.x;yy+=p.y*p.y;xy+=p.x*p.y;xz+=p.x/p.d;yz+=p.y/p.d;
  }
  const n=hits.length;
  xx-=x*x/n;yy-=y*y/n;xy-=x*y/n;xz-=x*z/n;yz-=y*z/n;
  const det=xx*yy-xy*xy;
  if(!(det>1e-9))return;
  const a=(xz*yy-yz*xy)/det,b=(yz*xx-xz*xy)/det;
  return {x:a,y:b,c:(z-a*x-b*y)/n};
}
function depth(m:Model,x:number,y:number){return 1/(m.x*x+m.y*y+m.c);}


function solve(f:Frame,camera:Frame,poly:UV[]){
  const x0=Math.min(...poly.map(p=>p[0])),x1=Math.max(...poly.map(p=>p[0]));
  const y0=Math.min(...poly.map(p=>p[1])),y1=Math.max(...poly.map(p=>p[1]));
  const w=x1-x0,h=y1-y0,hits:Hit[]=[];
  if(w<.025||h<.025)return;
  projectDepth(f,camera,(_,u,v,d)=>{
    if(u>x0&&u<x1&&v>y0&&v<y1&&inside(poly,u,v))hits.push({x:(u-x0)/w,y:(v-y0)/h,d});
  });
  if(hits.length<40)return;
  // Axial residuals grow with tilt. Evaluate orthogonal distance to
  // A*X + B*Y + C*depth = 1, with a separate cap at grazing angles.
  const k=camera.projection;
  function supports(m:Model){
    const a=m.x*k[0]/(2*w),b=-m.y*k[5]/(2*h);
    const c=m.c+m.x*((1-k[8])/2-x0)/w+m.y*((1+k[9])/2-y0)/h;
    const length=Math.hypot(a,b,c);
    return (p:Hit)=>{
      const predicted=depth(m,p.x,p.y);
      const tolerance=Math.max(.025,p.d*.016);
      return predicted>0&&Math.abs(predicted-p.d)<2*tolerance&&
        Math.abs(1-p.d/predicted)<tolerance*length;
    };
  }
  const sample=hits.filter((_,i)=>i%Math.ceil(hits.length/1200)===0);
  let best=0,model:Model|undefined,seed=481;
  const pick=()=>sample[(seed=seed*16807%2147483647)%sample.length];
  for(let i=0;i<64;i++){
    const trial=fit([pick(),pick(),pick()]);
    if(!trial)continue;
    let count=0;
    const matches=supports(trial);
    for(const p of sample)if(matches(p))count++;
    if(count>best){best=count;model=trial;}
  }
  if(!model||best<.7*sample.length)return;
  const refined=fit(sample.filter(supports(model)));
  if(!refined)return;
  const inliers=hits.filter(supports(refined));
  if(inliers.length<.75*hits.length)return;
  const points=[];
  for(const uv of poly){
    const x=(uv[0]-x0)/w,y=(uv[1]-y0)/h;
    const d=depth(refined,x,y);
    if(!(d>.1&&d<15)||!inliers.some(p=>Math.hypot(x-p.x,y-p.y)<.13))return;
    const point=reconstruct(camera,uv,d*1000);
    if(!project(f,point))return;
    points.push(point);
  }
  return {points,support:inliers.length,total:hits.length};
}

export function measureFace(f:Frame,outline:UV[],view:'photo'|'depth-guide',trace?:unknown[]){
  validateOutline(outline);
  const cameras=view==='photo'&&!f.registered?lenses(f).map(l=>l.camera):[f];
  const fits=cameras.map(cam=>solve(f,cam,outline));
  trace?.push({faceFits:fits});
  const [a,b]=fits;
  if(!a||cameras.length>1&&!b)throw Error('No consistent flat face. Use visible point spans.');
  const points=a.points;
  const sides=points.map((p,i)=>distance(p,points[(i+1)%points.length]));
  if(b){
    for(let i=0;i<sides.length;i++){
      const other=distance(b.points[i],b.points[(i+1)%points.length]);
      if(Math.abs(sides[i]-other)>Math.max(.75,sides[i]*.04))throw Error('Uncertain face dimensions. Try the depth guide.');
      sides[i]=(sides[i]+other)/2;
    }
  }
  const placed=!b||points.every((p,i)=>distance(p,b.points[i])<=1);
  return {points:placed?points:[],placement:placed?'supported':'size only',sideSpansIn:sides.map(s=>Math.round(s*10)/10),
    supportFraction:Math.round(100*Math.min(a.support/a.total,b?b.support/b.total:1))/100,
    scope:'Estimated perimeter of one visible plane, including last to first. No thickness or hidden depth inferred.'};
}
