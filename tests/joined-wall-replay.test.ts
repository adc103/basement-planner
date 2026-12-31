import { expect,it } from 'vitest';
import { Replay, type Recording } from '../src/lab/replay';
// A measured rectangular room. Scan each neighbor first, then select the
// back wall. Only look at the unknown left end when one neighbor exists.
function roomSweep(neighbors: number) {
  const size=160, pictures:Recording['pictures']=[], events:Recording['events']=[], chunks:Uint8Array[]=[];
  function add(yaw:number, narrow=false, x=0) {
    const s=Math.sin(yaw),c=Math.cos(yaw),fov=narrow?1.7:1;
    const pose=[c,0,s,0,0,1,0,0,-s,0,c,0,x,1.6,0,1];
    const data=new Uint8Array(size*size*4);
    for(let r=0;r<size;r++)for(let col=0;col<size;col++){
      const u=((col+.5)*2/size-1)/fov,v=1-(r+.5)*2/size,dx=s+c*u,dz=s*u-c;
      const mm=Math.round(1000*Math.min(((dx>0?2:-2)-x)/dx,2/Math.abs(dz),v>0?.8/v:-1.6/v));
      const p=(r*size+col)*4;data[p]=mm&255;data[p+1]=mm>>8;
    }
    pictures.push({width:size,height:size,start:chunks.length*data.length,at:chunks.length*100,projection:[fov,0,0,0,0,1,0,0,0,0,-1,-1,0,0,-.2,0],pose,head:pose,buffer:false,near:.1,far:'Infinity'});
    chunks.push(data);
  }
  for(const side of [1,-1].slice(0,neighbors)){
    add(side*Math.PI/2);add(side*Math.PI/2);
    const frameAt=pictures.at(-1)!.at;
    events.push({at:frameAt+50,frameAt,start:{p:[2*side,2.1,0],h:2.1,n:[-side,0],o:[],d:[]}});
    for(const yaw of [Math.PI/2,Math.PI/4,3*Math.PI/4]) for(let i=0;i<8;i++)add(side*yaw);
    events.push({at:pictures.at(-1)!.at+50,lock:{a:[2*side,side*2],b:[2*side,-side*2],n:[-side,0],surveyed:true,by:'trigger'}});
  }
  add(0,true);add(0,true);
  const frameAt=pictures.at(-1)!.at;
  events.push({at:frameAt+50,frameAt,start:{p:[0,2.1,-2],h:2.1,n:[0,1],o:[],d:[]}});
  for(let i=0;i<12;i++)add(0,true);
  if(neighbors===1) for(const x of [0,-.15,-.3]) for(let i=0;i<8;i++)add(-.79,false,x);
  const data=new Uint8Array(chunks.length*chunks[0].length);
  chunks.forEach((c,i)=>data.set(c,i*c.length));
  const r=new Replay({pictures,events,walls:[],ceiling:2.4,report:{flip:false}},data);
  return pictures.map((_,i)=>r.step(i));
}

it.each([0,1,2])('uses %i already scanned neighbors without making the user revisit their corners', neighbors => {
  const frames=roomSweep(neighbors).filter(f=>f.attempt===neighbors+1);
  const lock=frames.find(f=>f.lockAt!==undefined);
  if (!neighbors) {
    expect(lock).toBeUndefined();
    expect(frames.at(-1)?.held).toEqual([0,0]);
    return;
  }
  expect(lock).toBeDefined();
  expect(lock!.candidate).toHaveLength(neighbors+1);
  expect(lock!.evidence?.[0].reason).toBe('Joined wall');
  expect(lock!.evidence?.[1].reason).toBe(neighbors===2 ? 'Joined wall' : 'Verified');
  const line=lock!.candidate.at(-1)!;
  expect(Math.hypot(line.a[0]-line.b[0],line.a[1]-line.b[1])).toBeCloseTo(4,2);
  // For two neighbors the only frames after the selection look straight
  // at the middle of the new wall. Its narrow view misses both ends.
  if (neighbors===2) expect(lock!.at-frames[0].at).toBeLessThanOrEqual(400);
});
