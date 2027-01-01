import {describe,it,expect} from 'vitest';
import {depthMesh, MeshWallModel, pickMeshWall, sameMeshWall, sameMeshPreview, type RoomMesh} from '../src/lab/reconstruction/mesh-wall';
import {MeshModel,meshDifference} from '../src/lab/reconstruction/mesh-model';
import {recordScene,restoreScene} from '../src/lab/reconstruction/mesh-recording';
import type {DepthView} from '../src/lab/depth-decode';
type P2=[number,number];
type Segment=[P2,P2];
const square:Segment[]=[ [[-2,-2],[2,-2]],[[2,-2],[2,2]],[[2,2],[-2,2]],[[-2,2],[-2,-2]] ];
function picture(walls:Segment[],x:number,z:number,yaw:number,pitch=.12):DepthView{
  const size=160,fov=.85,c=Math.cos(yaw),s=Math.sin(yaw),p=Math.sin(pitch),q=Math.cos(pitch);
  const pose=[c,0,s,0,-s*p,q,c*p,0,-s*q,-p,c*q,0,x,1.55,z,1];
  const projection=[fov,0,0,0,0,fov,0,0,0,0,-1,-1,0,0,-.2,0];
  const depth=new Float32Array(size*size);
  for(let r=0;r<size;r++)for(let col=0;col<size;col++){
    const u=((col+.5)*2/size-1)/fov,v=(1-(r+.5)*2/size)/fov;
    const dx=c*u-s*p*v+s*q,dy=q*v+p,dz=s*u+c*p*v-c*q;
    let t=dy>0?(2.4-1.55)/dy:-1.55/dy;
    for(const [a,b] of walls){
      const sx=b[0]-a[0],sz=b[1]-a[1],det=dx*sz-dz*sx;
      if(Math.abs(det)<1e-8)continue;
      const tx=a[0]-x,tz=a[1]-z,hit=(tx*sz-tz*sx)/det,along=(tx*dz-tz*dx)/det;
      if(hit>0&&along>=0&&along<=1)t=Math.min(t,hit);
    }
    depth[r*size+col]=t>0&&t<6?t:0;
  }
  return {width:size,height:size,pose,projection,depth};
}
function savedWall(x1:number,x2:number,z:number):RoomMesh{
  return {label:'global mesh',vertices:new Float32Array([x1,0,z,x2,0,z,x2,2.4,z,x1,2.4,z]),indices:new Uint32Array([0,1,2,0,2,3])};
}
const len=(a:{a:P2;b:P2})=>Math.hypot(a.a[0]-a.b[0],a.a[1]-a.b[1]);
const aim=(model:MeshWallModel,x:number,z:number,dx:number,dz:number,t:number)=>pickMeshWall(model.snapshot().walls,[x,1.8,z],[dx,0,dz],t);
describe('mesh driven wall placement',()=>{
  it('retains actual indexed triangles without bridging discontinuities or missing returns',()=>{
    const v=picture(square,0,0,0), m=depthMesh(v);
    expect(m.indices.length).toBeGreaterThan(100);
    expect(m.indices.length%3).toBe(0);
    for(let i=0;i<m.indices.length;i+=3)for(let j=0;j<3;j++){
      const a=m.indices[i+j]*3,b=m.indices[i+(j+1)%3]*3;
      expect(Math.hypot(m.vertices[a]-m.vertices[b],m.vertices[a+1]-m.vertices[b+1],m.vertices[a+2]-m.vertices[b+2])).toBeLessThan(.191);
    }
  });
  it('selects one actual wall without requiring a closed room',()=>{
    const model=new MeshWallModel();
    for(const [x,yaw] of [[0,0],[-.3,.35],[.3,-.35]])model.add(picture([square[0]],x,0,yaw));
    const hit=aim(model,0,0,0,-1,2)!;expect(hit).toBeTruthy();
    expect(hit.wall.a[1]).toBeCloseTo(-2,2);expect(hit.wall.b[1]).toBeCloseTo(-2,2);
    expect(len(hit.wall)).toBeGreaterThan(3);
    expect(hit.wall.ends.every(e=>e.kind==='observed')).toBe(true);
    expect(pickMeshWall(model.snapshot().walls,[0,1.8,0],[0,0,-1],1)).toBeNull();
  });
  it('joins independently measured inside wall faces at exactly the same corner',()=>{
    const model=new MeshWallModel();
    for(const [x,z,yaw] of [[0,0,0],[.15,0,-.55],[.3,.1,-1.1],[0,.2,-1.6]])model.add(picture(square,x,z,yaw));
    const walls=model.snapshot().walls.map(m=>m.wall);
    const front=walls.find(w=>Math.abs(w.n[1])>.98&&Math.abs(w.d/w.n[1]+2)<.04);
    const side=walls.find(w=>Math.abs(w.n[0])>.98&&Math.abs(w.d/w.n[0]-2)<.04);
    expect(front).toBeTruthy();expect(side).toBeTruthy();
    const joint=[front!.a,front!.b].find(p=>Math.hypot(p[0]-2,p[1]+2)<.06);
    expect(joint).toBeTruthy();expect([side!.a,side!.b]).toContainEqual(joint);
  });
  it('uses a registered saved mesh to extend a current face, not a shifted scene',()=>{
    const model=new MeshWallModel(),frame=picture([square[0]],0,.1,0);
    model.setScene([savedWall(-2,2,-2)],[]);model.add(frame);
    const m=aim(model,0,0,0,-1,2)!;expect(m?.source).toBe('scene+live-mesh');
    expect(len(m.wall)).toBeCloseTo(4,1);
    const stale=new MeshWallModel();stale.setScene([savedWall(-5,5,-2.24)],[]);stale.add(frame);
    const q=aim(stale,0,0,0,-1,2)!;expect(q?.source).toBe('live-mesh');
    expect(len(q.wall)).toBeLessThan(4.2);
    expect(pickMeshWall(stale.snapshot().walls,[0,1.8,0],[0,0,-1],1.5)).toBeNull();
  });
  it('joins a perpendicular convex protrusion using the same intersection as an inside corner',()=>{
    // Front of a projecting column and its side (not a room polygon).
    const walls:Segment[]=[ [[-1,-2],[1,-2]],[[1,-2],[1,-3.8]] ];
    const model=new MeshWallModel();
    for(const [x,z,yaw] of [[1.8,0,-.35],[2,0,-.55],[2.6,-1,-.8],[.3,.2,0],[1.5,-2.5,-1.4]])model.add(picture(walls,x,z,yaw,.15));
    const q=model.snapshot().walls.map(m=>m.wall);
    const front=q.filter(w=>Math.abs(w.n[1])>.98&&Math.abs(w.d/ w.n[1]+2)<.08).sort((a,b)=>len(b)-len(a))[0];
    const side=q.filter(w=>Math.abs(w.n[0])>.98&&Math.abs(w.d/w.n[0]-1)<.08).sort((a,b)=>len(b)-len(a))[0];
    expect(front).toBeTruthy();expect(side).toBeTruthy();
    const joint=[front.a,front.b].find(p=>Math.hypot(p[0]-1,p[1]+2)<.07);
    expect(joint).toBeTruthy();expect([side.a,side.b]).toContainEqual(joint);
    expect(front.ends.some(e=>e.kind==='intersection')).toBe(true);
    expect(side.ends.some(e=>e.kind==='intersection')).toBe(true);
  });
  it('uses the exposed surface near the ray, not an occluding parallel face elsewhere',()=>{
    const model=new MeshWallModel(),walls:Segment[]=[...square,[[.25,-1.8],[1.8,-1.8]]];
    for(const [x,z,yaw] of [[0,0,0],[-.6,0,.3],[.6,0,-.3],[.15,.3,0]])model.add(picture(walls,x,z,yaw));
    const bare=aim(model,-.6,0,0,-1,2)!;
    expect(bare).toBeTruthy();expect(bare.wall.d/bare.wall.n[1]).toBeCloseTo(-2,1);
    const fg=aim(model,.8,0,0,-1,1.8)!;
    // An actual foreground face can be selected if the user points at it,
    // but cannot move the exposed wall selected by a separate ray.
    expect(fg).toBeTruthy();expect(fg.wall.d/fg.wall.n[1]).toBeCloseTo(-1.8,1);
    expect(sameMeshWall(bare.wall,fg.wall)).toBe(false);
  });
  it('does not confirm a shortened preview when the current wall has a different corner',()=>{
    // The headset capture showed a competing fit ~38 cm shorter than the
    // active candidate. Its overlap is adequate for duplicate detection,
    // but not for confirming the rendered outline.
    const model=new MeshWallModel();model.add(picture(square,0,0,0));
    const full=aim(model,0,0,0,-1,2)!.wall;
    const shorter={...full,a:[full.a[0]+.38,full.a[1]] as P2};
    expect(sameMeshWall(full,shorter)).toBe(true);
    expect(sameMeshPreview(shorter,full)).toBe(false);
    expect(sameMeshPreview(full,{...full,a:[full.a[0]+.01,full.a[1]]})).toBe(true);
    expect(sameMeshPreview(full,{...full,a:full.b,b:full.a})).toBe(true);
  });
  it('round-trips full native topology and replays the model deterministically',()=>{
    const mesh=savedWall(-2,2,-2),files:Record<string,Uint8Array>={};
    const rec=recordScene(1,0,1,[mesh],[],1,0,files), scene=restoreScene(rec,files);
    expect(scene.meshes[0]).toMatchObject(mesh);
    const a=new MeshModel(),b=new MeshModel(),request={epoch:1,at:10,frame:picture(square,0,0,0),scene,sceneId:1};
    const r=a.run(request),s=b.run(request);
    const trace={accepted:r.accepted,frames:r.snapshot.map.frames,triangles:r.snapshot.triangles,nativeTriangles:r.snapshot.nativeTriangles,walls:r.snapshot.walls,ms:r.ms};
    expect(meshDifference(trace,s)).toBe(false);
    const roundoff=structuredClone(s);roundoff.snapshot.walls[0].wall.d+=1e-10;
    expect(meshDifference(trace,roundoff)).toBe(false);
    roundoff.snapshot.walls[0].wall.d+=.001;
    expect(meshDifference(trace,roundoff)).toBe(true);
    expect(b.run({epoch:2,at:20}).snapshot.walls).toEqual([]);
  });
});
