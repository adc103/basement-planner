import type {Frame, UV} from './photo-measure.js';
import {projectDepth} from './photo-path.js';
import {worldToPlan} from './alignment.js';
import {INCH_M} from './units.js';
import {measurementPath, type Measurement} from './measurement.js';

export type ShapeKind='top'|'rail'|'face'|'square';
export type Landmarks={kind:ShapeKind;points:UV[];subject:string};
export type GeometryInput=Landmarks & {frame:Frame;lens:Frame;width:number;height:number;rgba:Uint8ClampedArray};
type V=number[];
type Sample={x:number;y:number;z:number;P:V;hold:boolean};
type Scene=ReturnType<typeof register>;

// Geometry stays in tracking-space inches (Y up) until the preview is built.
const dot=(a:V,b:V)=>a.reduce((s,v,i)=>s+v*b[i],0);
const add=(a:V,b:V,k=1)=>a.map((v,i)=>v+k*b[i]);
const sub=(a:V,b:V)=>add(a,b,-1);
const len=(a:V)=>Math.hypot(...a);
const unit=(a:V)=>a.map(v=>v/len(a));
const dist=(a:V,b:V)=>len(sub(a,b));
const avg=(xs:V[])=>xs[0].map((_,j)=>xs.reduce((s,x)=>s+x[j],0)/xs.length);
function quant(x:V,f=.5){
 if(!x.length)return NaN;
 x=x.slice().sort((a,b)=>a-b);
 const i=(x.length-1)*f,j=Math.floor(i);
 return x[j]+(i-j)*(x[Math.ceil(i)]-x[j]);
}
const mad=(x:V)=>{const m=quant(x);return quant(x.map(v=>Math.abs(v-m)))};
const cross=([a,b]:V,[c,d]:V)=>a*d-b*c;
function register({frame:f,lens,rgba,width:W,height:H}:GeometryInput){
 const r=lens.pose,k=lens.projection,C=r.slice(12,15).map(x=>x/INCH_M);
 const ray=([x,y]:V)=>[0,1,2].map(i=>r[i]*(2*x/W-1+k[8])/k[0]+r[i+4]*(1-2*y/H+k[9])/k[5]-r[i+8]);
 const pts:Sample[]=[],bins=new Map<number,Sample[]>();
 projectDepth(f,lens,(i,u,v,depth)=>{
  const x=u*W,y=v*H,z=depth/INCH_M;
  const t={x,y,z,P:add(C,ray([x,y]),z),hold:(i%f.width+Math.floor(i/f.width)*3)%5===0};
  const id=Math.floor(y/4)*65536+Math.floor(x/4);
  if(!bins.has(id))bins.set(id,[]);
  bins.get(id)!.push(t);pts.push(t);
 });
 // Choose supported foreground before comparing any proposed geometry.
 function front([x,y]:V){
  let a=[]
  for(let i=-2;i<=2;i++)for(let j=-2;j<=2;j++){
   for(const t of bins.get((Math.floor(y/4)+j)*65536+Math.floor(x/4)+i)||[])
    if((t.x-x)**2+(t.y-y)**2<=64)a.push(t.z)
  }
  a.sort((a,b)=>a-b)
  for(let i=0;i+3<a.length;i++){
   if(a[i+3]-a[i]>1.25)continue
   let g=a.slice(i).filter(z=>z-a[i]<=1.25)
   return {z:quant(g),mixed:a.at(-1)!-a[0]>2,n:g.length}
  }
 }
 const image=(x:number,y:number)=>{
  const j=4*(Math.max(0,Math.min(W-1,Math.floor(x)))+W*Math.max(0,Math.min(H-1,Math.floor(y))))
  return (rgba[j]+2*rgba[j+1]+rgba[j+2])/4
 }
 function project(P:V){
  const v=sub(P,C),coord=(i:number)=>dot(v,r.slice(i,i+3)),z=-coord(8)
  return [W*(1-k[8]+k[0]*coord(0)/z)/2,H*(1+k[9]-k[5]*coord(4)/z)/2,z]
 }
 return {C,ray,pts,front,image,W,H,floor:f.floorIn!,project}
}
function edges(q:V[],img:Scene["image"]){
 const lines=q.map((a,i)=>{
  const b=q[(i+1)%4],t=unit(sub(b,a)),n=[-t[1],t[0]]
  const tests=[]
  for(let j=0;j<48;j++){
   const v=.08+.84*j/47,[x,y]=add(a,sub(b,a),v),g=[]
   for(let off=-9;off<=9;off++){
    const sample=(s:number)=>img(x+n[0]*s,y+n[1]*s)
    g.push(Math.min(45,Math.abs(sample(off+2)-sample(off-2))))
   }
   tests.push({v,g})
  }
  let best=-Infinity,line
  for(let l=-9;l<=9;l++)for(let h=-9;h<=9;h++){
   let score=0
   for(const {v,g} of tests)score+=g[9+Math.round(l*(1-v)+h*v)]
   score=score/tests.length-.35*(Math.abs(l)+Math.abs(h))
   if(score>best){best=score;line=[add(a,n,l),add(b,n,h)]}
  }
  return best>8&&line?line:[a,b]
 })
 return q.map((p,i)=>{
  const [a,b]=lines[(i+3)%4],[c,d]=lines[i],v=sub(b,a),w=sub(d,c)
  const hit=add(a,v,cross(sub(c,a),w)/cross(v,w))
  return dist(hit,p)<14?hit:p
 })
}
function fitFace(samples:Sample[]){
 // Iteratively trim a plane in inverse axial depth, keeping pose and projection fixed.
 let group=samples,model!:(x:number,y:number)=>number
 for(let pass=0;pass<4;pass++){
  if(group.length<24)throw Error('Sparse face')
  let X=avg(group.map(t=>[t.x,t.y,1/t.z])),aa=0,bb=0,ab=0,ac=0,bc=0
  for(const t of group){
   let a=t.x-X[0],b=t.y-X[1],c=1/t.z-X[2]
   aa+=a*a;bb+=b*b;ab+=a*b;ac+=a*c;bc+=b*c
  }
  const det=aa*bb-ab*ab
  if(det<=1e-6)throw Error('Degenerate face')
  const l=(bb*ac-ab*bc)/det,h=(aa*bc-ab*ac)/det
  model=(x,y)=>1/(X[2]+l*(x-X[0])+h*(y-X[1]))
  const err=(t:Sample)=>Math.abs(t.z-model(t.x,t.y)),cut=Math.max(.45,2.8*quant(group.map(err)))
  group=group.filter(t=>err(t)<=cut)
 }
 return model
}
function solve(scene:Scene,marks:UV[],kind:ShapeKind){
 // Edge snapping improves tops and rails but can snap a picture frame to its inner border.
 const snap=kind!=='face';
 const {C,ray,pts,image,W,H,floor}=scene
 let q=marks.map(([x,y])=>[x*W,y*H]),flags:string[]=[]
 const ground=(uv:V)=>{let d=ray(uv);return add(C,d,(floor-C[1])/d[1])}
 if(kind==='rail'){
  if(snap)for(let i=2;i<8;i++){
   const [x,y]=q[i];let best=12
   for(let j=-5;j<=5;j++){
    const score=quant(Array.from({length:11},(_,k)=>image(x+k-5,y+j+2)-image(x+k-5,y+j-2)))*(i%2?1:-1)
    if(score>best){best=score;q[i]=[x,y+j]}
   }
  }
  const [a,b,c,d,e,f]=q.slice(0,6).map(ground),axis=unit(sub(b,a)),n=[-axis[2],0,axis[0]]
  const r=q.slice(6).map(ray),[t,h,l,w]=r.map(v=>add(C,v,dot(sub(a,C),n)/dot(v,n)))
  const tangents=r.slice(0,2).map(v=>unit(add(v,axis,-dot(v,axis))))
  const diameter=Math.abs(dot(sub(a,C),n)/dot(unit(avg(tangents)),n))*dist(tangents[0],tangents[1])
  if(Math.abs(dist(c,d)-dist(e,f))>1)flags.push('foot disagreement')
  if(dist(q[6],q[7])<20)flags.push('thin rail')
  return {dims:[dist(l,w),(dist(c,d)+dist(e,f))/2,t[1]-floor,diameter],points:[a,b,c,d,e,f,t,h,l,w],center:avg([a,b]),flags,kind}
 }
 const initial=q
 if(snap){
  const raw=q,refined=edges(q,image)
  // On foreshortened faces a second visible edge can dominate the gradient.
  const spans=q.map((p,i)=>dist(p,q[(i+1)%4]))
  const weight=Math.min(1,4*Math.min(...spans)/Math.max(...spans))
  q=raw.map((p,i)=>add(p,sub(refined[i],p),weight))
 }
 const c=avg(q),bound=q.map((a,i)=>{
  const t=unit(sub(q[(i+1)%4],a)),n=[-t[1],t[0]],s=dot(n,sub(a,c))
  return n.map(x=>x/s)
 })
 const core:Sample[]=[],rim:Sample[]=[],hold:Sample[]=[],outer:Sample[]=[]
 for(const t of pts){
  const x=t.x-c[0],y=t.y-c[1]
  let rho=-Infinity
  for(const n of bound)rho=Math.max(rho,x*n[0]+y*n[1])
  if(rho>1.15&&rho<1.65&&!t.hold)outer.push(t)
  if(rho<.72)(t.hold?hold:core).push(t)
  else if(rho>.76&&rho<.98&&!t.hold)rim.push(t)
 }
 if(core.length<25)throw Error('Insufficient depth')
 if(kind==='square'){
  if(outer.length<100)throw Error('Need visible wall around the shelf.');
  let fit
  try{fit=extrusion(scene,initial,outer)}catch{flags.push('wall unavailable')}
  if(fit&&fit.spread<=2){
   const P=fit.points
   flags.push('shelf front inferred from wall and visible back edges')
   if(fit.spread>1)flags.push('back edges disagree')
   return {...fit,kind,flags,dims:[P.reduce((s,p,i)=>s+dist(p,P[(i+1)%4]),0)/4],center:avg(P),uv:initial}
  }
  throw Error('Cannot verify the shelf front from its back edges.')
 }
 const h=quant(core.map(t=>t.P[1]))
 let point:(uv:V)=>V,residual:V,offset=0
 if(kind==='top'){
  point=uv=>{const v=ray(uv);return add(C,v,(h-C[1])/v[1])}
  residual=hold.map(t=>t.P[1]-h)
 }else{
  const z=fitFace(core),sectors=Array.from({length:12},():number[]=>[])
  for(const t of rim){
   const delta=t.z-z(t.x,t.y)
   const i=Math.floor((Math.atan2(t.y-c[1],t.x-c[0])+Math.PI)*6/Math.PI)%12
   if(Math.abs(delta)<6)sectors[i].push(delta)
  }
  const shifts=sectors.filter(g=>g.length>=6).map(g=>quant(g,.25))
  if(shifts.length>=8&&mad(shifts)<.6)offset=Math.min(0,quant(shifts))
  else flags.push('rim inconsistent')
  point=uv=>add(C,ray(uv),z(uv[0],uv[1])+offset)
  residual=hold.map(t=>t.z-z(t.x,t.y)-offset)
 }
 const P=q.map(point)
 if(kind==='top'&&snap){
  // A bad corner breaks closure. Infer it from the most nearly orthogonal triplet.
  const options=P.map((p,i)=>{
   const a=sub(P[(i+1)%4],p),b=sub(P[(i+3)%4],p),j=(i+2)%4
   const candidate=add(add(p,a),b),uv=scene.project(candidate).slice(0,2)
   return {candidate,uv,j,cos:Math.abs(dot(unit(a),unit(b))),shift:dist(q[j],uv)}
  }).sort((a,b)=>a.cos-b.cos)
  const best=options.filter(o=>o.cos<=options[0].cos+.015).sort((a,b)=>a.shift-b.shift)[0]
  if(dist(add(P[0],P[2]),add(P[1],P[3]))>2&&best.cos<.06&&best.shift<48){
   P[best.j]=best.candidate;q[best.j]=best.uv;flags.push('corner inferred')
  }
 }
 const side=P.map((p,i)=>dist(p,P[(i+1)%4]))
 const [a,b]=[(side[0]+side[2])/2,(side[1]+side[3])/2].sort((a,b)=>b-a)
 if(Math.max(Math.abs(side[0]-side[2]),Math.abs(side[1]-side[3]))>1)flags.push('opposite edges disagree')
 if(quant(residual.map(Math.abs))>1)flags.push('interior disagreement')
 const dims=kind==='top'?(Number.isFinite(floor)?[a,b,h-floor]:[a,b]):[b,a]
 return {dims,points:P,center:avg(P),kind,flags,offset,holdCount:hold.length,holdMedian:quant(residual),uv:q}
}

// Axial depths, positive when the proposed edge lies behind the foreground.
// This is a consistency check on the same scan, not ground truth.
function validate(scene:Scene,points:V[],rail=false){
 const pairs=rail?[[0,1],[2,3]]:[[0,1],[1,2],[2,3],[3,0]]
 const errors=[];let mixed=0
 for(const [a,b] of pairs)for(let i=0;i<25;i++){
  const uvz=scene.project(add(points[a],sub(points[b],points[a]),(i+.5)/25))
  const obs=scene.front(uvz)
  if(obs){errors.push(uvz[2]-obs.z);mixed+=Number(obs.mixed)}
 }
 return {supported:errors.length,total:25*pairs.length,mixed,signed:quant(errors),absolute:quant(errors.map(Math.abs))}
}
function measure(scene:Scene,marks:UV[],kind:ShapeKind){
 const t=solve(scene,marks,kind),rail=kind==='rail'
 const v=validate(scene,rail?t.points.slice(2,6):t.points,rail)
 if(v.supported<v.total*.6)t.flags.push('sparse support')
 if(v.mixed>v.supported*.5)t.flags.push('mixed foreground')
 if(v.absolute>1)t.flags.push('edge disagreement')
 return {...t,validation:v}
}

// Open-backed object. Estimate the wall, then look for visible back edges
// corresponding to a common extrusion of the marked front outline.
function extrusion(scene:Scene,q:V[],outer:Sample[]){
 const {C,ray,image,project}=scene
 const z=fitFace(outer),r=q.map(ray),center=avg(q)
 const plane=(uv:V)=>add(C,ray(uv),z(uv[0],uv[1]))
 const a=plane(center),b=sub(plane(add(center,[20,0])),a),c=sub(plane(add(center,[0,20])),a)
 let n=unit([b[1]*c[2]-b[2]*c[1],b[2]*c[0]-b[0]*c[2],b[0]*c[1]-b[1]*c[0]])
 if(dot(n,sub(C,a))<0)n=n.map(x=>-x)
 const d=dot(n,sub(C,a))
 if(quant(outer.map(t=>Math.abs(dot(n,sub(t.P,a)))))>.8)return
 const sample=([x,y]:V)=>{
  x-=.5;y-=.5
  const u=x-Math.floor(x),v=y-Math.floor(y)
  return (1-v)*((1-u)*image(x,y)+u*image(x+1,y))+v*((1-u)*image(x,y+1)+u*image(x+1,y+1))
 }
 const steps=Array.from({length:210},(_,i)=>.5+i*.05).filter(s=>s<d*.45).map(s=>{
  const P=r.map(v=>add(C,v,(s-d)/dot(v,n)))
  return {s,P,px:P.map(p=>project(add(p,n,-s)).slice(0,2))}
 })
 if(!steps.length)return
 const scores=[]
 for(let i=0;i<4;i++){
  const j=(i+1)%4,end=steps.at(-1)!.px,mid=avg([q[i],q[j]]),shift=sub(avg([end[i],end[j]]),mid)
  if(len(shift)<3||dot(shift,sub(mid,center))<0)continue
  scores.push(steps.map(({px})=>{
   const v=sub(px[j],px[i]),normal=unit([-v[1],v[0]])
   if(Math.abs(dot(normal,sub(avg([px[i],px[j]]),mid)))<3)return 0
   return quant(Array.from({length:55},(_,k)=>{
    const p=add(px[i],v,.15+.7*k/54)
    return Math.abs(sample(add(p,normal,1.5))-sample(add(p,normal,-1.5)))
   }))
  }))
 }
 if(scores.length<2)return
 const peak=(xs:V)=>xs.indexOf(Math.max(...xs)),means=avg(scores),k=peak(means)
 if(k===0||k===steps.length-1||means[k]<8)return
 const votes=scores.map(v=>steps[peak(v)].s)
 return {points:steps[k].P,wallGap:steps[k].s,votes,spread:Math.max(...votes)-Math.min(...votes)}
}

export function fitLandmarks(input:GeometryInput){
 const {kind,frame,points,subject}=input;
 const rail=kind==='rail';
 if(points.length!==(rail?10:4)||points.some(p=>p.some(x=>!Number.isFinite(x)||x<0||x>1)))
  throw Error(rail?'Use exactly ten rail landmarks.':'Use exactly four corners in perimeter order.');
 if(!rail){
  const turns=points.map((p,i)=>cross(sub(points[(i+1)%4],p),sub(points[(i+2)%4],p)));
  if(!turns.every(x=>x>.0002)&&!turns.every(x=>x<-.0002))throw Error('Use a convex perimeter with distinct visible corners.');
 }else{
  if(!Number.isFinite(frame.floorIn))throw Error('No measured floor for the feet.');
  if(points[6][1]>=points[7][1])throw Error('Mark the top and then the underside of the upper tube.');
 }
 const scene=register(input);
 const result=measure(scene,points,kind);
 const {dims,validation,flags}=result;
 if(dims.some(x=>!Number.isFinite(x)||x<.1||x>600)||result.points.some(p=>{
  const [x,y,z]=scene.project(p);
  return !Number.isFinite(x+y+z)||z<=0||z>590;
 }))throw Error('Unstable geometry. Check the landmarks and shape.');
 if(validation.supported<(rail?10:20))throw Error('Insufficient edge depth to verify this outline.');
 if(kind==='top'&&dims.length===2)flags.push('no measured floor for height');
 const plan=result.points.map(([x,y,z])=>({...worldToPlan(frame.transform,{x:x*INCH_M,z:z*INCH_M}),z:y}));
 let preview:Measurement|undefined;
 if(rail){
  // Measure straight spans, without inventing curved elbow geometry.
  const [a,b,c,d,e,f,t,h,l,w]=plan;
  const vertices=[a,b,c,d,e,f,t,h,{...l,z:t.z},{...w,z:t.z},{...a,z:t.z},{...b,z:t.z}];
  preview={points:vertices,edges:[[2,3],[4,5],[0,10],[1,11],[6,7],[8,9]],
    evidence:vertices.map(()=>'fitted')};
 }else preview=measurementPath(plan,true,'fitted',kind==='top'?frame.floorIn:undefined);
 if(!preview||preview.edges.length<4)throw Error('Could not construct the outline.');
 preview.subject=subject;
 const names=rail?['outsideWidth','footLength','height','tubeDiameter']:
  kind==='top'?['longSide','shortSide','heightAboveFloor']:kind==='square'?['side']:['shortSide','longSide'];
 const dimensionsIn=Object.fromEntries(dims.map((x,i)=>[names[i],Math.round(x*100)/100]));
 return {preview,dimensionsIn,flags,validation};
}
