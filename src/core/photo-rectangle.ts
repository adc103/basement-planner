import { project, reconstruct, type Frame, type UV } from './photo-measure.js';
import { INCH_M } from './units.js';

function median(values:number[]){
  values.sort((a,b)=>a-b);
  return values[Math.floor(values.length/2)];
}

// Vision supplies a hypothesis. Fit a horizontal plane from distributed
// interior samples, intersect the four rays, then locate physical boundaries.
export function measureTop(f:Frame, corners:UV[]){
  if(corners.length!==4||corners.some(p=>p.some(v=>!(v>0&&v<1))))
    throw Error('Need four visible corners inside the view.');
  const turns=corners.map(([x,y],i)=>{
    const [a,b]=corners[(i+1)%4],[c,d]=corners[(i+2)%4];
    return (a-x)*(d-b)-(b-y)*(c-a);
  });
  if(turns.some(t=>t*turns[0]<=0||Math.abs(t)*f.width*f.height<100))
    throw Error('Need a larger convex outline in perimeter order.');
  const sample=([u,v]:UV)=>{
    const x=Math.floor(u*f.width),y=Math.floor(v*f.height);
    if(x<0||x>=f.width||y<0||y>=f.height)return NaN;
    const mm=f.mm[y*f.width+x];
    return mm&&mm<15000?reconstruct(f,[(x+.5)/f.width,(y+.5)/f.height],mm).z:NaN;
  };
  const heights:number[]=[];
  for(let i=1;i<=12;i++)for(let j=1;j<=12;j++){
    const u=i/13,v=j/13;
    const axis=(k:number)=>(1-v)*((1-u)*corners[0][k]+u*corners[1][k])+v*((1-u)*corners[3][k]+u*corners[2][k]);
    const h=sample([axis(0),axis(1)]);
    if(Number.isFinite(h))heights.push(h);
  }
  const z=median(heights);
  if(!(z>=4&&z<f.pose[13]/INCH_M-6))throw Error('No elevated top below the viewer.');
  const points=corners.map(uv=>{
    const eye=f.pose[13]/INCH_M;
    const mm=1000*(z-eye)/(reconstruct(f,uv,1000).z-eye);
    if(!(mm>0&&mm<15000))throw Error('Corner ray misses the tabletop plane.');
    return reconstruct(f,uv,mm);
  });
  // Average opposite edges. Use an orthonormal basis in plan inches.
  const dx=points[1].x-points[0].x+points[2].x-points[3].x;
  const dy=points[1].y-points[0].y+points[2].y-points[3].y;
  const length=Math.hypot(dx,dy),c=dx/length,s=dy/length;
  const a=points.map(p=>c*p.x+s*p.y),b=points.map(p=>c*p.y-s*p.x);
  const point=(x:number,y:number)=>({x:c*x-s*y,y:s*x+c*y,z});
  const hits:number[]=[];
  function edge(offset:number,opposite:number,start:number,end:number,swap:boolean){
    const sign=Math.sign(opposite-offset),found:number[]=[];
    for(let i=1;i<=9;i++){
      const t=start+(end-start)*i/10;
      const delta=(r:number)=>{
        const q=offset+sign*r,uv=project(f,swap?point(t,q):point(q,t));
        return uv?sample(uv)-z:NaN;
      };
      // Seek a transition close to the proposed edge. Missing returns
      // and foreground occluders cannot count as a drop.
      for(let j=0;j<=12;j++){
        const r=Math.ceil(j/2)*(j%2?-.5:.5);
        if(Math.abs(delta(r+.5))<=1.25&&Math.abs(delta(r+2))<=1.25&&delta(r-.5)<-1.25&&delta(r-2.5)<-2.5){
          found.push(offset+sign*r);break;
        }
      }
    }
    const middle=median(found),n=found.filter(k=>Math.abs(k-middle)<=1.25).length;
    if(n<7)throw Error('Unsupported tabletop edge '+(hits.length+1)+' ('+n+'/9). Try a higher view.');
    hits.push(n);
    return middle;
  }
  const x=(a[0]+a[3])/2,X=(a[1]+a[2])/2,y=(b[0]+b[1])/2,Y=(b[2]+b[3])/2;
  if(!(X-x>=8&&Math.abs(Y-y)>=8)||Math.max(Math.abs(a[0]-a[3]),Math.abs(a[1]-a[2]),
    Math.abs(b[0]-b[1]),Math.abs(b[2]-b[3]))>5)throw Error('Corners do not form a plausible rectangle.');
  // Perspective gives nearby clutter disproportionate weight in image
  // space. Validate coverage at uniform intervals on the actual plane.
  const support=[0,0,0,0];
  for(let i=1;i<=12;i++)for(let j=1;j<=12;j++){
    const uv=project(f,point(x+(X-x)*i/13,y+(Y-y)*j/13));
    if(uv&&Math.abs(sample(uv)-z)<=1.25)support[Number(i>6)+2*Number(j>6)]++;
  }
  if(support.some(n=>n<15)||support.reduce((a,b)=>a+b)<96)
    throw Error('Insufficient level interior across all four quadrants.');
  const l=edge(x,X,y,Y,false),r=edge(X,x,y,Y,false),t=edge(y,Y,l,r,true),d=edge(Y,y,l,r,true);
  const w=r-l,h=Math.abs(d-t);
  if(Math.min(w,h)<8)throw Error('Surface too small.');
  const box=[point(l,t),point(r,t),point(r,d),point(l,d)];
  if(box.some((p,i)=>!project(f,p)||Math.hypot(p.x-points[i].x,p.y-points[i].y)>5))
    throw Error('Refined corners disagree with the visible outline.');
  return {longSideIn:Math.round(Math.max(w,h)),shortSideIn:Math.round(Math.min(w,h)),elevationIn:Math.round(z),
    corners:box,edgeSupportOfNine:hits,interiorSupportOf36:support,longEdge:[box[0],box[w>=h?1:3]]};
}
