import { expect, it } from 'vitest';
import { Replay, type Recording } from '../src/lab/replay';

// Synthetic 4 m wall. A cabinet blocks the lower left. A short movement
// changes the viewpoint at both ends. Outer rays have correlated bias.
function sweep(size: number, move: boolean, blocked = false, frameAt = 100, curtainTop = 0, height = 2.1) {
  const pictures: Recording['pictures'] = [];
  const poses = [0,0,0,...[1,-1].flatMap(side =>
    Array.from({ length:16 }, (_,i) => side*(move && i>=7 ? (i>=10 ? 1.15 : 1.02) : .79)))];
  const data = new Uint8Array(size*size*4*poses.length);
  const projection = [1,0,0,0,0,1,0,0,0,0,-1,-1,0,0,-.2,0];
  for (const [index, yaw] of poses.entries()) {
    const s = Math.sin(yaw), c = Math.cos(yaw);
    const x = move && Math.abs(yaw)>1 ? Math.sign(yaw)*.17 : 0;
    const pose = [c,0,s,0,0,1,0,0,-s,0,c,0,x,1.6,0,1];
    const start = index*size*size*4;
    pictures.push({ blocked, at:index*100, start, projection, pose, head:pose, width:size,height:size,buffer:false,near:.1,far:'Infinity' });
    for (let row=0;row<size;row++) for (let col=0;col<size;col++) {
      const u=(col+.5)*2/size-1, v=1-(row+.5)*2/size;
      const dx=s+c*u, dz=s*u-c;
      let depth=Math.min(dz<0?-2/dz:8,((dx>0?2:-2)-x)/dx,v>0?.8/v:-1.6/v);
      if (dz<0 && x-dx/dz < -.3 && 1.6-v/dz < 1.35) depth=Math.min(depth,-1/dz);
      // A curtain projects 12 cm into the room on the adjoining right wall.
      const curtain = (1.88-x)/dx;
      if (dx>0 && 1.6 + v*curtain < curtainTop) depth = Math.min(depth,curtain);
      const mm = Math.round(1000*depth - (Math.abs(u)>.8 ? 45 : 0) + 4*Math.sin(row+index));
      const p=start+(row*size+col)*4;
      data[p]=mm&255; data[p+1]=mm>>8;
    }
  }
  const meta: Recording = { pictures, events:[{at:150,frameAt,start:{p:[0,height,-2],n:[0,1],h:height,o:[],d:[]}}],
    report:{flip:false}, walls:[], ceiling:2.4 };
  const replay = new Replay(meta,data);
  return pictures.map((_,i) => replay.step(i));
}

it.each([160,320])('recovers a single selected wall without adding either neighbor at %i px', size => {
  const frames=sweep(size,true);
  const lock=frames.find(f=>f.lockAt!==undefined);
  expect(lock).toBeDefined();
  expect(lock!.candidate).toHaveLength(1);
  const l=lock!.candidate[0];
  expect(Math.abs(l.a[0]-2)).toBeLessThan(.025);
  expect(Math.abs(l.b[0]+2)).toBeLessThan(.025);
  expect(Math.abs(l.a[1]+2)).toBeLessThan(.025);
  expect(lock!.recorded).toHaveLength(0);
});

it('withholds automatic lock for a static view at each corner', () => {
  const frames=sweep(160,false);
  expect(frames.at(-1)?.held).toEqual([1,1]);
  expect(frames.some(f=>f.lockAt!==undefined)).toBe(false);
});

it('keeps both ends and length unchanged after an automatic lock without any other wall', () => {
  const frames = sweep(320,true);
  const lock = frames.findIndex(f => f.lockAt !== undefined);
  expect(lock).toBeGreaterThan(0);
  expect(frames.length - lock).toBeGreaterThan(2);
  for (const f of frames.slice(lock)) {
    expect(f.candidate).toEqual(frames[lock].candidate);
    expect(f.trial).toBe(frames[lock].trial);
  }
});

it('honors the recorded lock block even after both corners settle', () => {
  const frames = sweep(160,true,true);
  expect(frames.at(-1)?.held).toEqual([1,1]);
  expect(frames.some(f => f.lockAt !== undefined)).toBe(false);
});

it('reports a missing selection frame instead of substituting another pose', () => {
  const frames = sweep(160,true,false,75);
  expect(frames.at(-1)?.stage).toBe('Missing seed');
  expect(frames.at(-1)?.candidate).toHaveLength(0);
});

it.each([160,320])('keeps the same corner above a curtain at %i px', size => {
  const measure = (top: number) => sweep(size,true,false,100,top,2.29).find(f => f.lockAt)?.trial;
  const clear = measure(0), draped = measure(2.14);
  expect(draped).toBeDefined();
  expect(draped).toEqual(clear);
  expect(Math.abs(draped!.a[0]-2)).toBeLessThan(.025);
});

it('measures at the chosen height even below the usual upper wall region', () => {
  const lock = sweep(160,true,false,100,0,1.25).find(f => f.lockAt);
  expect(lock).toBeDefined();
  expect(Math.abs(lock!.trial!.a[0]-2)).toBeLessThan(.025);
});
