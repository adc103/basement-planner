import { expect, it } from 'vitest';
import { confirmations, PlaneSurvey, WallCloud } from '../src/lab/plane-survey';
import { LineRoom, type LockedLine } from '../src/lab/line-room';
import { unpack } from '../src/lab/replay';
import { strToU8, zipSync } from 'fflate';

const seed: LockedLine = { a:[1.88,-2], b:[-2,-2], n:[0,1], next:[[1.88,-.3],null] };

// Two halves of the selected strip of a side wall 12 cm beyond a biased edge. The lamp
// occupies one bin with many more samples than the entire exposed wall.
function view(x: number, z: number, wall = 2, upperOnly = false) {
  const c = new WallCloud();
  c.x=x; c.z=z; c.yaw=Math.atan2(wall-x,-1-z);
  for (let i=0;i<14;i++) for (const h of upperOnly ? [2.1] : [2,2.1]) {
    for (let j=0;j<5;j++) {
      c.xyz.set([wall+.002*(j-2),h,-1.75+i*.1],c.size); c.size+=3;
    }
  }
  for (let j=0;j<300;j++) { c.xyz.set([1.75,2.1,-1.35],c.size); c.size+=3; }
  return c;
}

it('requires different poses and intersects the neighboring plane without adding it', () => {
  const s = new PlaneSurvey(2.05), room = new LineRoom(), v = view(0,0);
  for (let i=0;i<20;i++) s.solve(seed,v,i*100);
  expect(s.ends[0].ready).toBe(false);
  s.solve(seed,view(.18,0),2000);
  expect(s.ends[0].ready).toBe(false);
  const l=s.solve(seed,view(.35,0),2100);
  expect(s.ends[0].ready).toBe(true);
  expect(l.a[0]).toBeCloseTo(2,2);
  expect(l.b).toEqual(seed.b);
  expect(s.ends[1].ready).toBe(false);
  room.add(l);
  expect(room.count).toBe(1);
});

it('rejects single-height evidence and incompatible depth at a second pose', () => {
  const s = new PlaneSurvey(2.05);
  s.solve(seed,view(0,0,2,true),0);
  s.solve(seed,view(.3,0,2,true),100);
  expect(s.ends[0].views).toBe(0);
  s.solve(seed,view(0,0),200);
  s.solve(seed,view(.3,0,1.84),300);
  expect(s.ends[0].ready).toBe(false);
});

it('preserves an exact pin as the independent end is measured', () => {
  const s = new PlaneSurvey(2.05), room = new LineRoom();
  const pinned: LockedLine = {...seed,fixed:[false,true]};
  s.solve(pinned,view(0,0),0);
  s.solve(pinned,view(.15,0),100);
  const next=s.solve(pinned,view(.3,0),200);
  expect(next.a[0]).toBeCloseTo(2,2);
  expect(next.b).toBe(pinned.b);
  room.add(next);
  room.undo();
  expect(room.count).toBe(0);
});

it('rejects incomplete depth instead of measuring zero-filled frames', () => {
  const pictures = [{width:160,height:160,start:0}];
  const file = zipSync({'walls.json':strToU8(JSON.stringify({pictures,events:[]})), 'depth.bin':new Uint8Array(8)});
  expect(() => unpack(file)).toThrow('Invalid depth frame');
});

it('keeps a ten-centimeter conflict visible and withholds automatic confirmation', () => {
  const room = new LineRoom(), survey = new PlaneSurvey(2.05);
  const back: LockedLine = {a:[2,-2], b:[-2,-2], n:[0,1], surveyed:true};
  room.add(back);
  const side: LockedLine = {a:[2,1], b:[2,-2.1], n:[-1,0], surveyed:true};
  const shown = room.preview(side);
  expect(shown.b).toEqual(side.b);
  expect(shown.corners[1]).toBe(false);
  for (const end of survey.ends) end.ready = true;
  expect(confirmations(side,shown,[true,true],survey)).toEqual([true,false]);
  expect(survey.ends[1].reason).toBe('Corner mismatch');
  expect(room.preview({...side,b:[2,-2.02]}).b).toEqual(back.a);
  room.add(side);
  expect(room.walls()[0].a).toEqual(back.a);
});

it('ignores a distant continuation when measuring the near corner', () => {
  const s = new PlaneSurvey(2.05);
  for (const x of [0,.2,.4]) {
    const c = view(x,0);
    for (let i=0;i<c.size;i+=3) if (c.xyz[i+2] > -.8) c.xyz[i] = 1.84;
    const line = s.solve(seed,c,x*1000);
    if (x === .4) expect(line.a[0]).toBeCloseTo(2,2);
  }
});

it('does not treat turning in place as a second camera position', () => {
  const s = new PlaneSurvey(2.05);
  for (let i=0; i<5; i++) {
    const c = view(0,0);
    c.yaw += (i-2)*.12;
    s.solve(seed,c,i*100);
  }
  expect(s.ends[0].views).toBeGreaterThanOrEqual(3);
  expect(s.ends[0].reason).toBe('Step sideways');
  expect(s.ends[0].ready).toBe(false);
});

it('treats a geometrically joined end as confirmed without another return survey', () => {
  const r = new LineRoom(), s = new PlaneSurvey(2.05);
  r.add({a:[2,1],b:[2,-2],n:[-1,0],surveyed:true,next:[null,[0,-2]]});
  const raw: LockedLine = {a:[1,-2],b:[-1,-2],n:[0,1],surveyed:true};
  const complete = r.complete(raw), shown = r.preview(complete);
  expect(shown.corners).toEqual([true,false]);
  expect(confirmations(complete,shown,[false,false],s)).toEqual([true,false]);
  expect(s.ends[0].reason).toBe('Joined wall');
  expect(s.ends[1].ready).toBe(false);
});
