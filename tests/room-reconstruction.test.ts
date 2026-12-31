import { describe, expect, it } from 'vitest';
import { RoomMap, pickWall, selectedWall } from '../src/lab/reconstruction/room-map.js';
import type { DepthView } from '../src/lab/depth-decode.js';

type P2=[number,number];
const box:P2[]=[[-2,-2],[2,-2],[2,2],[-2,2]];
/** Raycast a known room into an organized depth image, including foreground
 * occlusion, an arbitrary polygon and a calibrated tilted sensor. */
function frame(yaw:number,x=0,z=0,pitch=.12,fov=.95,curtain=false,polygon=box):DepthView{
  const size=160, depth=new Float32Array(size*size);
  const s=Math.sin(yaw),c=Math.cos(yaw),p=Math.sin(pitch),q=Math.cos(pitch),eye=1.55;
  const pose=[c,0,s,0,-s*p,q,c*p,0,-s*q,-p,c*q,0,x,eye,z,1];
  const projection=[fov,0,0,0,0,fov,0,0,0,0,-1,-1,0,0,-.2,0];
  for(let row=0;row<size;row++)for(let col=0;col<size;col++){
    const u=((col+.5)*2/size-1)/fov,v=(1-(row+.5)*2/size)/fov;
    const dx=c*u-s*p*v+s*q,dy=q*v+p,dz=s*u+c*p*v-c*q;
    let t=dy>0?(2.4-eye)/dy:-eye/dy;
    for(let i=0;i<polygon.length;i++){
      const a=polygon[i],b=polygon[(i+1)%polygon.length],ux=b[0]-a[0],uz=b[1]-a[1];
      const det=dx*uz-dz*ux;
      if(Math.abs(det)<1e-8)continue;
      const r=((a[0]-x)*uz-(a[1]-z)*ux)/det;
      const h=((a[0]-x)*dz-(a[1]-z)*dx)/det;
      if(r>0&&h>=0&&h<=1)t=Math.min(t,r);
    }
    if(curtain&&dz<0){
      const d=(-1.7-z)/dz,y=eye+dy*d,xx=x+dx*d;
      if(d>0&&y<1.95&&y>.2&&Math.abs(xx)<1.85)t=Math.min(t,d);
    }
    depth[row*size+col]=t<8?t:0;
  }
  return {width:size,height:size,projection,pose,depth};
}
const sweep=(curtain=false,polygon=box)=>{
  const room=new RoomMap();
  // Nobody has selected or added a wall. Look along both existing returns
  // and at the exposed upper surface from several viewpoints.
  const views=[0,.55,-.55,.85,-.85,0];
  for(let i=0;i<views.length;i++)room.add(frame(views[i],i%2?.12:-.12,0,.17,.82,curtain,polygon),i*200);
  return room;
};

describe('passive architectural reconstruction',()=>{
  it('discovers the wall and both return planes before any wall is added',()=>{
    const room=sweep(),w=pickWall(room.snapshot.walls,[0,2.05,-2]);
    expect(w).not.toBeNull();
    expect(w!.ready).toBe(true);
    expect(w!.ends.map(e=>e.kind)).toEqual(['intersection','intersection']);
    expect(Math.hypot(w!.a[0]-w!.b[0],w!.a[1]-w!.b[1])).toBeCloseTo(4,1);
    expect(w!.d).toBeCloseTo(-2,2);
    expect(w!.bottom.y).toBeCloseTo(0,1);
    expect(w!.top.y).toBeCloseTo(2.4,2);
    expect(w!.top.measured).toBe(true);
  });
  it('does not complete an unobserved end or turn repeated stationary images into independent views',()=>{
    const room=new RoomMap(), v=frame(0,0,0,0,2.2);
    for(let i=0;i<12;i++)room.add(v,i*200);
    expect(room.snapshot.frames).toBe(1);
    const w=pickWall(room.snapshot.walls,[0,1.6,-2]);
    expect(w).not.toBeNull();
    expect(w!.ready).toBe(false);
    expect(w!.ends.every(e=>e.kind==='observed')).toBe(true);
  });
  it('preserves a real upper-wall hit above a foreground curtain without snapping a curtain hit through it',()=>{
    const room=sweep(true);
    const wall=pickWall(room.snapshot.walls,[0,2.15,-2]);
    expect(wall).not.toBeNull();
    expect(wall!.d).toBeCloseTo(-2,1);
    expect(wall!.top.y).toBeCloseTo(2.4,1);
    expect(wall!.top.measured).toBe(true);
    expect(Math.hypot(wall!.a[0]-wall!.b[0],wall!.a[1]-wall!.b[1])).toBeGreaterThan(3.7);
    const curtain=pickWall(room.snapshot.walls,[0,1.4,-1.7]);
    expect(curtain?.plane).not.toBe(wall!.plane);
    expect(selectedWall(room.snapshot.walls,wall!.plane,[0,1.4,-1.7])).toBeNull();
  });
  it('does not invent a right angle in a trapezoid room',()=>{
    const room=sweep(false,[[-2,-2],[2,-2],[2.8,2],[-2,2]]);
    const w=pickWall(room.snapshot.walls,[0,2.1,-2]);
    expect(w).not.toBeNull();
    expect(w!.ends.every(e=>e.kind==='intersection')).toBe(true);
    const side=room.snapshot.walls.find(q=>q.plane===w!.ends[0].neighbor);
    expect(side).toBeDefined();
    expect(Math.abs(side!.n[0])).toBeGreaterThan(.9);
    expect(Math.abs(side!.n[1])).toBeGreaterThan(.1);
  });
  it('does not use a saved scene plane to create a wall in the absence of live evidence',()=>{
    const room=new RoomMap();
    room.setScene([{label:'wall',points:[[-2,0,-2],[-2,2.4,-2],[2,2.4,-2],[2,0,-2]]}],1);
    room.add(frame(0,0,0,0,2.5),0);
    expect(pickWall(room.snapshot.walls,[1.9,1.6,-2])).toBeNull();
    expect(room.snapshot.scene).toHaveLength(1);
  });
});
