import { describe, expect, it } from 'vitest';
import { RoomMap, type Point } from '../src/lab/reconstruction/room-map.js';
import type { DepthView } from '../src/lab/depth-decode.js';

type P2=[number,number];
const box:P2[]=[[-2,-2],[2,-2],[2,2],[-2,2]];
/** Raycast a known room into an organized depth image, including foreground
 * occlusion, an arbitrary polygon and a calibrated tilted sensor. */
function frame(yaw:number,x=0,z=0,pitch=.12,fov=.95,curtain=false,polygon=box,curtainTop=1.95,curtainZ=-1.7):DepthView{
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
      const d=(curtainZ-z)/dz,y=eye+dy*d,xx=x+dx*d;
      if(d>0&&y<curtainTop&&y>.2&&Math.abs(xx)<1.85)t=Math.min(t,d);
    }
    depth[row*size+col]=t<8?t:0;
  }
  return {width:size,height:size,projection,pose,depth};
}
describe('bounded depth observations',()=>{
  it('records observed depth and actual ceiling/floor without inventing wall boundaries',()=>{
    const room=new RoomMap();
    for(const [i,yaw] of [0,.55,-.55,.85,-.85,0].entries())
      room.add(frame(yaw,i%2?.12:-.12,0,.17,.82),i*200);
    expect(room.snapshot.frames).toBe(6);
    expect(room.snapshot.observed.length).toBeGreaterThan(30);
    expect(room.snapshot.horizontal.find(h=>h.ceiling&&h.views>=2)?.y).toBeCloseTo(2.4,2);
    expect(room.snapshot.horizontal.find(h=>!h.ceiling&&h.views>=2)?.y).toBeCloseTo(0,2);
  });
  it('does not turn stationary images into separate observations',()=>{
    const room=new RoomMap(),v=frame(0,0,0,0,2.2);
    for(let i=0;i<12;i++)room.add(v,i*200);
    expect(room.snapshot.frames).toBe(1);
    expect(room.cornerAt([-2,2.4,-2])).toBeNull();
  });
  it('saved scene data is strictly diagnostic, not a source of corners',()=>{
    const room=new RoomMap();
    room.setScene([{label:'wall',points:[[-2,0,-2],[-2,2.4,-2],[2,2.4,-2],[2,0,-2]]}],1);
    room.add(frame(0,0,0,0,2.5),0);
    expect(room.cornerAt([-2,2.4,-2])).toBeNull();
    expect(room.snapshot.scene).toHaveLength(1);
  });
});

describe('local three-plane corners',()=>{
  const pointError=(p:Point,a:Point)=>Math.hypot(p[0]-a[0],p[1]-a[1],p[2]-a[2]);
  function scan(curtain=false, noise=false, polygon=box, curtainTop=2.12, curtainZ=-1.82){
    const room=new RoomMap();
    const views=[.65,.85,.45,.95,.55,-.65,-.85,-.45,-.95,-.55];
    for(let i=0;i<views.length;i++){
      const v=frame(views[i],(i%3-1)*.15,.10,.28,.82,curtain,polygon,curtainTop,curtainZ);
      if(noise){
        let state=91827+i;
        for(let k=0;k<v.depth.length;k++){
          state=(Math.imul(state,1664525)+1013904223)>>>0;
          if(v.depth[k]>0){
            const d=v.depth[k], c=k%v.width,r=Math.floor(k/v.width),m=v.pose,q=v.projection;
            const u=d*((c+.5)*2/v.width-1+q[8])/q[0],w=d*(1-(r+.5)*2/v.height+q[9])/q[5];
            const x=m[12]+m[0]*u+m[4]*w-m[8]*d,y=m[13]+m[1]*u+m[5]*w-m[9]*d,z=m[14]+m[2]*u+m[6]*w-m[10]*d;
            const crease=Math.abs(y-2.4)<.065&&(Math.abs(z+2)<.065||Math.abs(Math.abs(x)-2)<.065);
            v.depth[k]+=(state/4294967296-.5)*.016+(i%2===0?.004:-.004)+(crease?.05:0);
          }
        }
      }
      room.add(v,i*200);
    }
    return room;
  }
  it('recovers both exact corners even when the pointer is deliberately off',()=>{
    const room=scan();
    for(const expected of [[-2,2.4,-2],[2,2.4,-2]] as Point[]){
      const measured=room.cornerAt([expected[0]+.12,expected[1],expected[2]+.10]);
      expect(measured).not.toBeNull();
      expect(pointError(measured!.point,expected)).toBeLessThan(.015);
      expect(measured!.views).toBeGreaterThanOrEqual(2);
    }
  });
  it('keeps the fitted junction stable under small changes in the aim',()=>{
    const room=scan(true,true), corner:Point=[-2,2.4,-2];
    const first=room.cornerAt(corner);
    expect(first).not.toBeNull();
    for(const [x,z] of [[.14,0],[-.14,0],[0,.14],[0,-.14]]){
      const measured=room.cornerAt([corner[0]+x,corner[1]+.003,corner[2]+z]);
      expect(measured).not.toBeNull();
      expect(pointError(measured!.point,first!.point)).toBeLessThan(.015);
    }
  });
  it('fits the local ceiling rather than returning the rough search height',()=>{
    const room=scan();
    for(const y of [2.35,2.43]){
      const measured=room.cornerAt([-1.9,y,-1.9]);
      expect(measured).not.toBeNull();
      expect(measured!.point[1]).toBeCloseTo(2.4,2);
    }
  });
  it('rejects foreground curtain depth and stays within 2 cm under noisy multi-view depth',()=>{
    const room=scan(true,true);
    for(const expected of [[-2,2.4,-2],[2,2.4,-2]] as Point[]){
      const measured=room.cornerAt([expected[0]+.10,expected[1],expected[2]+.10]);
      expect(measured).not.toBeNull();
      expect(pointError(measured!.point,expected)).toBeLessThan(.02);
    }
  });
  it('withholds a corner when a high curtain hides the actual upper wall',()=>{
    expect(scan(true,true,box,2.21,-1.7).cornerAt([-1.9,2.4,-1.9])).toBeNull();
  });
  it('does not make a corner from a wall face or a single viewpoint',()=>{
    const room=scan();
    expect(room.cornerAt([0,2.4,-2])).toBeNull();
    const one=new RoomMap();
    one.add(frame(.65,0,0,.28,.82),0);
    expect(one.cornerAt([-2,2.4,-2])).toBeNull();
  });
  it('finds a non-orthogonal corner without forcing right angles',()=>{
    const poly:P2[]=[[-2,-2],[2,-2],[2.8,2],[-2,2]];
    const room=scan(false,true,poly);
    const measured=room.cornerAt([1.88,2.4,-1.9]);
    expect(measured).not.toBeNull();
    expect(pointError(measured!.point,[2,2.4,-2])).toBeLessThan(.025);
    const [a,b]=measured!.normals!;
    expect(Math.abs(a[0]*b[0]+a[1]*b[1])).toBeGreaterThan(.12);
  });
});
