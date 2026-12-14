import { describe, expect, it } from 'vitest';
import { teeJoins, wallsFromScan, type P3, type ScanPlane } from '../src/core/roomScan';
import { dist } from '../src/core/geom2d';

// World meters -> plan inches, identity orientation.
const toPlan = (w: P3) => ({ p: { x: w.x / 0.0254, y: w.z / 0.0254 }, y: w.y });

/** A vertical wall plane from (x0,z0) to (x1,z1), 2.4 m tall, slightly short of the corners like real scans. */
function wall(x0: number, z0: number, x1: number, z1: number): ScanPlane {
  return {
    label: 'wall',
    points: [
      { x: x0, y: 0, z: z0 },
      { x: x1, y: 0, z: z1 },
      { x: x1, y: 2.4, z: z1 },
      { x: x0, y: 2.4, z: z0 },
    ],
  };
}

describe('wallsFromScan', () => {
  // A 4 m x 3 m room, each wall face trimmed 5 cm at both ends.
  const planes: ScanPlane[] = [
    wall(0.05, 0, 3.95, 0),
    wall(4, 0.05, 4, 2.95),
    wall(3.95, 3, 0.05, 3),
    wall(0, 2.95, 0, 0.05),
    { label: 'floor', points: [{ x: 0, y: 0.01, z: 0 }, { x: 4, y: 0.01, z: 0 }, { x: 4, y: 0.01, z: 3 }] },
    { label: 'ceiling', points: [{ x: 0, y: 2.4, z: 0 }, { x: 4, y: 2.4, z: 0 }, { x: 4, y: 2.4, z: 3 }] },
    { label: 'table', points: [{ x: 1, y: 0.7, z: 1 }] },
  ];
  const r = wallsFromScan(planes, toPlan, 8);

  it('finds four walls and the floor/ceiling heights', () => {
    expect(r.walls).toHaveLength(4);
    expect(r.floorY).toBeCloseTo(0.01);
    expect(r.ceilingY).toBeCloseTo(2.4);
  });

  it('moves centerlines outward by half the foundation thickness and closes the corners', () => {
    const inch = 1 / 0.0254;
    const corner = { x: -4, y: -4 }; // outward of (0,0) by 4" each way
    const ends = r.walls.flatMap((w) => [w.a, w.b]);
    expect(ends.filter((e) => dist(e, corner) < 1e-6)).toHaveLength(2);
    const far = { x: 4 * inch + 4, y: 3 * inch + 4 };
    expect(ends.filter((e) => dist(e, far) < 1e-6)).toHaveLength(2);
  });

  it('returns nothing when there are no walls', () => {
    expect(wallsFromScan([], toPlan, 8).walls).toHaveLength(0);
  });

  it('turns two rooms sharing a wall into one wall with its real thickness and door', () => {
    // Room A: x 0..3 m, room B: x 3.13..6 m (a 13 cm = ~5" wall between), both 0..3 m deep.
    const floor = (x0: number, x1: number): ScanPlane => ({ label: 'floor', points: [{ x: x0, y: 0, z: 0 }, { x: x1, y: 0, z: 0 }, { x: x1, y: 0, z: 3 }, { x: x0, y: 0, z: 3 }] });
    const two: ScanPlane[] = [
      wall(0, 0, 3, 0), wall(3, 0, 3, 3), wall(3, 3, 0, 3), wall(0, 3, 0, 0), floor(0, 3),
      wall(3.13, 0, 6, 0), wall(6, 0, 6, 3), wall(6, 3, 3.13, 3), wall(3.13, 3, 3.13, 0), floor(3.13, 6),
      // An 82 cm wide, 2.03 m tall door frame in the shared wall, seen from room A.
      { label: 'door frame', points: [{ x: 3, y: 0, z: 1.0 }, { x: 3, y: 0, z: 1.82 }, { x: 3, y: 2.03, z: 1.82 }, { x: 3, y: 2.03, z: 1.0 }] },
    ];
    const res = wallsFromScan(two, toPlan, 8);
    const inch = 1 / 0.0254;
    const shared = res.walls.filter((w) => Math.abs(w.a.x - w.b.x) < 1 && w.a.x > 2.9 * inch && w.a.x < 3.2 * inch);
    expect(shared).toHaveLength(1);
    expect(shared[0].thickness).toBeCloseTo(0.13 * inch, 0);
    expect(shared[0].a.x).toBeCloseTo(3.065 * inch, 0);
    expect(shared[0].openings).toHaveLength(1);
    const door = shared[0].openings![0];
    expect(door.type).toBe('door');
    expect(door.width).toBeCloseTo(0.82 * inch, 0);
    expect(door.height).toBeCloseTo(2.03 * inch, 0);
    // The outside walls are still single faces pushed out by half the foundation.
    expect(res.walls).toHaveLength(7);
  });
});

describe('T-junctions from Space Setup', () => {
  const inch = 1 / 0.0254;
  // Two rooms side by side (0..3 m and 3..6 m by 3 m deep). The partition
  // between them is traced from both rooms (faces 10 cm apart) and stops
  // 25 cm short of the long walls at both ends, as Space Setup often does;
  // the long walls run the whole 6 m, so the partition's ends are nowhere
  // near any wall's end.
  const planes: ScanPlane[] = [
    wall(0, 0, 6, 0),
    wall(6, 3, 0, 3),
    wall(0, 3, 0, 0),
    wall(6, 0, 6, 3),
    wall(2.95, 0.25, 2.95, 2.75),
    wall(3.05, 2.75, 3.05, 0.25),
    // Each room's floor reaches its own face of the partition.
    { label: 'floor', points: [{ x: 0, y: 0, z: 0 }, { x: 2.95, y: 0, z: 0 }, { x: 2.95, y: 0, z: 3 }, { x: 0, y: 0, z: 3 }] },
    { label: 'floor', points: [{ x: 3.05, y: 0, z: 0 }, { x: 6, y: 0, z: 0 }, { x: 6, y: 0, z: 3 }, { x: 3.05, y: 0, z: 3 }] },
  ];
  const r = wallsFromScan(planes, toPlan, 8);
  const partition = r.walls.find((w) => Math.abs(w.a.x - w.b.x) < 1e-6 && Math.abs(w.a.x - 3 * inch) < 1)!;

  it('the partition reaches the centre line of both long walls', () => {
    expect(partition).toBeDefined();
    expect(partition.thickness).toBe(4); // 10 cm, to the quarter inch
    const ys = [partition.a.y, partition.b.y].sort((p, q) => p - q);
    expect(ys[0]).toBeCloseTo(-4, 6); // south wall centre line, 4 in outside its face
    expect(ys[1]).toBeCloseTo(3 * inch + 4, 6);
  });

  it('the long walls are split there, so all three share the joint', () => {
    expect(r.walls).toHaveLength(7);
    for (const end of [partition.a, partition.b]) {
      const sharing = r.walls.flatMap((w) => [w.a, w.b]).filter((e) => dist(e, end) < 1e-6);
      expect(sharing).toHaveLength(3);
    }
  });

  it('a wall that runs a little past the through-wall is trimmed back to it too', () => {
    const over = wallsFromScan(
      [wall(0, 0, 6, 0), wall(3, 1.5, 3, -0.15), { label: 'floor', points: [{ x: 0, y: 0, z: 0 }, { x: 6, y: 0, z: 0 }, { x: 6, y: 0, z: 3 }] }],
      toPlan,
      8,
    );
    const branch = over.walls.find((w) => Math.abs(w.a.x - w.b.x) < 1e-6)!;
    expect(Math.min(branch.a.y, branch.b.y)).toBeCloseTo(-4, 6);
    expect(over.walls).toHaveLength(3);
  });
});

describe('a Space Setup T-junction in the plan', () => {
  it('shares one node, and the branch ends flush on the through-wall face', async () => {
    const { createEmptyPlan } = await import('../src/core/plan');
    const { PlanStore } = await import('../src/core/store');
    const { replaceExistingWalls } = await import('../src/core/ops');
    const { computeFootprints, footprintPoly } = await import('../src/core/wallGeometry');
    const r = wallsFromScan(
      [
        wall(0, 0, 6, 0),
        wall(3, 1.5, 3, 0.25),
        wall(3.1, 0.25, 3.1, 1.5),
        { label: 'floor', points: [{ x: 0, y: 0, z: 0 }, { x: 3, y: 0, z: 0 }, { x: 3, y: 0, z: 2 }, { x: 0, y: 0, z: 2 }] },
        { label: 'floor', points: [{ x: 3.1, y: 0, z: 0 }, { x: 6, y: 0, z: 0 }, { x: 6, y: 0, z: 2 }, { x: 3.1, y: 0, z: 2 }] },
      ],
      toPlan,
      8,
    );
    const store = new PlanStore(createEmptyPlan());
    store.edit('import', (d) => void replaceExistingWalls(d, r.walls, 96));
    const plan = store.plan;
    expect(plan.walls).toHaveLength(3);
    const degree = new Map<string, number>();
    for (const w of plan.walls) for (const n of [w.a, w.b]) degree.set(n, (degree.get(n) ?? 0) + 1);
    expect([...degree.values()].filter((k) => k === 3)).toHaveLength(1);
    // The branch (the wall running along y) stops at the through-wall's face, y = 0.
    const branch = plan.walls.find((w) => {
      const a = plan.nodes.find((n) => n.id === w.a)!;
      const b = plan.nodes.find((n) => n.id === w.b)!;
      return Math.abs(a.x - b.x) < 1e-6;
    })!;
    // Its two face corners at the joint sit on the through-wall's face (the hub
    // point that fills the joint lies inside the through-wall, out of sight).
    const fp = computeFootprints(plan).get(branch.id)!;
    const atJoint = fp.a.y < fp.b.y ? [fp.leftA, fp.rightA] : [fp.leftB, fp.rightB];
    for (const c of atJoint) expect(c.y).toBeCloseTo(0, 3);
    void footprintPoly;
  });
});

describe('chained T-junctions', () => {
  // A host wall whose own start tees into another wall (moving that start by
  // 5 in), with a branch teeing into the host at x = 50. Every order of the
  // three must give the same joint: the branch and both host pieces share it.
  const mk = (a: { x: number; y: number }, b: { x: number; y: number }) => {
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    return { a, b, d: { x: (b.x - a.x) / len, y: (b.y - a.y) / len }, thickness: 4 };
  };
  const make = () => ({
    host: mk({ x: 0, y: 0 }, { x: 200, y: 0 }),
    branch: mk({ x: 50, y: 100 }, { x: 50, y: 10 }),
    side: mk({ x: -5, y: -100 }, { x: -5, y: 100 }),
  });
  const orders: Array<Array<'host' | 'branch' | 'side'>> = [
    ['host', 'branch', 'side'], ['host', 'side', 'branch'], ['branch', 'host', 'side'],
    ['branch', 'side', 'host'], ['side', 'host', 'branch'], ['side', 'branch', 'host'],
  ];
  for (const order of orders) {
    it(`order ${order.join(', ')}`, () => {
      const set = make();
      const out = teeJoins(order.map((k) => set[k]), new Set());
      const branch = out.find((l) => Math.abs(l.a.x - l.b.x) < 1e-9 && Math.abs(l.a.x - 50) < 1e-9)!;
      expect(branch).toBeDefined();
      const joint = branch.a.y < branch.b.y ? branch.a : branch.b;
      expect(joint.x).toBeCloseTo(50, 9);
      expect(joint.y).toBeCloseTo(0, 9);
      const hostPieces = out.filter((l) => Math.abs(l.a.y) < 1e-9 && Math.abs(l.b.y) < 1e-9);
      expect(hostPieces).toHaveLength(2);
      const sharing = hostPieces.flatMap((l) => [l.a, l.b]).filter((e) => Math.hypot(e.x - joint.x, e.y - joint.y) < 1e-9);
      expect(sharing).toHaveLength(2);
      // And the host's start met the side wall.
      expect(Math.min(...hostPieces.map((l) => Math.min(l.a.x, l.b.x)))).toBeCloseTo(-5, 9);
    });
  }
});

describe('chained T-junctions through the importer', () => {
  // Space Setup planes for the same three walls, in every order: a long side
  // wall, a host wall stopping 15 cm short of it, and a branch stopping 25 cm
  // short of the host's middle. Same joints every time, each shared by three ends.
  const planes = [
    wall(-0.15, -3, -0.15, 3),
    wall(0, 0, 5, 0),
    wall(1.27, 2, 1.27, 0.25),
    { label: 'floor', points: [{ x: -0.15, y: 0, z: -3 }, { x: 5, y: 0, z: -3 }, { x: 5, y: 0, z: 3 }, { x: -0.15, y: 0, z: 3 }] },
  ] as ScanPlane[];
  const perms = (xs: number[]): number[][] => (xs.length <= 1 ? [xs] : xs.flatMap((x, i) => perms([...xs.slice(0, i), ...xs.slice(i + 1)]).map((p) => [x, ...p])));
  const key = (p: { x: number; y: number }) => `${p.x.toFixed(6)},${p.y.toFixed(6)}`;
  let reference: string | null = null;
  for (const order of perms([0, 1, 2])) {
    it(`walls in order ${order.join(',')}`, () => {
      const r = wallsFromScan([...order.map((i) => planes[i]!), planes[3]!], toPlan, 8);
      const ends = new Map<string, number>();
      for (const w of r.walls) for (const e of [w.a, w.b]) ends.set(key(e), (ends.get(key(e)) ?? 0) + 1);
      const tees = [...ends].filter(([, n]) => n === 3).map(([k]) => k).sort();
      expect(tees).toHaveLength(2); // host into the side wall, branch into the host
      const sig = JSON.stringify({ tees, n: r.walls.length });
      reference ??= sig;
      expect(sig).toBe(reference);
    });
  }
});

 it('pairs opposing oriented wall planes even without a floor scan', () => {
  const result=wallsFromScan([
    {...wall(3,0,3,3),normal:{x:-1,y:0,z:0}},
    {...wall(3.13,3,3.13,0),normal:{x:1,y:0,z:0}},
  ],toPlan,8);
  expect(result.walls).toHaveLength(1);
  expect(result.walls[0].thickness).toBeCloseTo(0.13/0.0254,0);
  expect(result.walls[0].a.x).toBeCloseTo(3.065/0.0254,0);
  expect(result.walls[0].bothFaces).toBe(true);
});


it('trusts the oriented plane even when the floor covers both sides or disagrees',()=>{
  const face={...wall(0,0,4,0),normal:{x:0,y:0,z:-1}};
  for(const z0 of [-3,0]){
    const floor:ScanPlane={label:'floor',points:[{x:0,y:0,z:z0},{x:4,y:0,z:z0},{x:4,y:0,z:3},{x:0,y:0,z:3}]};
    const [w]=wallsFromScan([face,floor],toPlan,8).walls;
    expect(w.a.y).toBeCloseTo(4,8);expect(w.b.y).toBeCloseTo(4,8);
    expect(w.seenSide!.y).toBeLessThan(0);
  }
});

it('splits a true + crossing into four segments at one node with gap-free miters',async()=>{
  const {createEmptyPlan}=await import('../src/core/plan');
  const {PlanStore}=await import('../src/core/store');
  const {replaceExistingWalls}=await import('../src/core/ops');
  const {computeFootprints,footprintPoly}=await import('../src/core/wallGeometry');
  const planes=[{...wall(-2.54,-.1016,2.54,-.1016),normal:{x:0,y:0,z:-1}},{...wall(-.1016,-2.54,-.1016,2.54),normal:{x:-1,y:0,z:0}}];
  const result=wallsFromScan(planes,toPlan,8);
  expect(result.walls).toHaveLength(4);
  const store=new PlanStore(createEmptyPlan());store.edit('import',d=>void replaceExistingWalls(d,result.walls,96));
  const plan=store.plan,degree=new Map<string,number>();
  for(const w of plan.walls)for(const n of [w.a,w.b])degree.set(n,(degree.get(n)??0)+1);
  expect([...degree.values()].filter(n=>n===4)).toHaveLength(1);
  let area=0;
  for(const fp of computeFootprints(plan).values()){
    const poly=footprintPoly(fp);expect(poly.every(p=>Number.isFinite(p.x+p.y))).toBe(true);
    expect(poly.every(p=>Math.abs(p.x)<=104.0001&&Math.abs(p.y)<=104.0001)).toBe(true);
    area+=Math.abs(poly.reduce((s,p,i)=>{const q=poly[(i+1)%poly.length];return s+p.x*q.y-p.y*q.x;},0))/2;
  }
  expect(area).toBeCloseTo(3264,4);
});

it('fits a rectangular scanned fixture and keeps every resize on its own axis',async()=>{
  const {fixturesFromScan}=await import('../src/core/roomScan');
  const {createEmptyPlan}=await import('../src/core/plan');
  const {fixtureFootprint}=await import('../src/core/fixtures');
  const {handlesFor,resizeVolume,volumeBounds,volumeHandlePoint}=await import('../src/core/handles');
  const yaw=.4,c=Math.cos(yaw),s=Math.sin(yaw);
  const corners=[[-30,-15],[30,-15],[28,15],[-29,15]].flatMap(([x,y])=>[0,32].map(z=>({p:{x:70+c*x-s*y,y:90+s*x+c*y},z})));
  const plan=createEmptyPlan(),[f]=fixturesFromScan(plan,[{label:'table',corners}]);
  if(f.shape!=='box')throw Error('Expected scanned box');
  expect(f.outline).toBeUndefined();expect(f.width).toBeCloseTo(60,6);expect(f.depth).toBeCloseTo(30,6);expect(f.yaw).toBeCloseTo(yaw,6);
  plan.fixtures.push(f);
  const poly=fixtureFootprint(plan,f),bounds=volumeBounds(plan,f.id,false)!;
  const handles=handlesFor(plan,'fixture',f.id);expect(handles).toHaveLength(5);
  for(const h of handles){
    if(h.kind!=='volume-resize')throw Error('Expected volume handle');
    if(!h.top){
      expect(poly.some((p,i)=>{const q=poly[(i+1)%poly.length];return Math.hypot((p.x+q.x)/2-h.x,(p.y+q.y)/2-h.y)<1e-6;})).toBe(true);
    }else expect([h.x,h.y,h.z]).toEqual([bounds.x,bounds.y,bounds.z+bounds.height]);
    const opposite={sx:-h.sx as -1|0|1,sy:-h.sy as -1|0|1,top:false};
    const before=volumeHandlePoint(bounds,opposite);
    const next=resizeVolume(bounds,h,10*(h.sx*c-h.sy*s),10*(h.sx*s+h.sy*c),10,false);
    expect(next.width-bounds.width).toBeCloseTo(h.sx?10:0);
    expect(next.depth-bounds.depth).toBeCloseTo(h.sy?10:0);
    expect(next.height-bounds.height).toBeCloseTo(h.top?10:0);
    const after=volumeHandlePoint(next,opposite);expect(after.x).toBeCloseTo(before.x);expect(after.y).toBeCloseTo(before.y);
    expect(next.z).toBe(bounds.z);expect(next.yaw).toBe(bounds.yaw);
  }
});

it('uses the projected plane tangent and inward normal with translated, rotated plan coordinates',()=>{
  const angle=.6,c=Math.cos(angle),s=Math.sin(angle);
  const mapped=(w:P3)=>({p:{x:123+(c*w.x-s*w.z)/.0254,y:-45+(s*w.x+c*w.z)/.0254},y:w.y});
  const plane={...wall(0,0,4,0),normal:{x:0,y:0,z:-1}};
  // Simulate a slightly tilted plane polygon, with its horizontal projection
  // wider at the top. The mean projected plane is still at z=0.
  plane.points[0].z=-.01;plane.points[1].z=-.01;
  plane.points[2].z=.01;plane.points[3].z=.01;
  const [w]=wallsFromScan([plane],mapped,8).walls;
  const inward={x:s,y:-c},origin=mapped({x:0,y:0,z:0}).p;
  for(const p of [w.a,w.b])expect((p.x-origin.x)*inward.x+(p.y-origin.y)*inward.y).toBeCloseTo(-4,8);
  expect((w.b.x-w.a.x)*inward.x+(w.b.y-w.a.y)*inward.y).toBeCloseTo(0,8);
});

it('resizes a legacy skewed scan box through the actual store edit path',async()=>{
  const {createEmptyPlan,boxFixture}=await import('../src/core/plan');
  const {PlanStore}=await import('../src/core/store');
  const {updateFixture}=await import('../src/core/ops');
  const {fixtureFootprint}=await import('../src/core/fixtures');
  const {handlesFor,resizeVolume,volumeBounds}=await import('../src/core/handles');
  const plan=createEmptyPlan(),f=boxFixture({id:'scan-box',kind:'real',source:'scan',category:'table',label:'Table',locked:false},[{x:0,y:0},{x:60,y:0},{x:56,y:30},{x:3,y:30}],0,32,.15);
  if(f.shape!=='box')throw Error('Expected box');
  f.outline=[{x:-.5,y:-.5},{x:.5,y:-.5},{x:.4,y:.5},{x:-.4,y:.5}];
  plan.fixtures.push(f);const store=new PlanStore(plan);
  for(const axis of [[-1,0],[1,0],[0,-1],[0,1],[0,0]]){
    const h=handlesFor(store.plan,'fixture',f.id).find(h=>h.kind==='volume-resize'&&h.sx===axis[0]&&h.sy===axis[1]);
    if(!h||h.kind!=='volume-resize')throw Error('Missing handle');
    const v=volumeBounds(store.plan,f.id,false)!;
    const next=resizeVolume(v,h,8*(h.sx*Math.cos(v.yaw)-h.sy*Math.sin(v.yaw)),8*(h.sx*Math.sin(v.yaw)+h.sy*Math.cos(v.yaw)),8,false);
    store.edit('Resize',d=>updateFixture(d,f.id,{x:next.x,y:next.y,width:next.width,depth:next.depth,...(h.top?{height:next.height}:{})}));
    const actual=store.plan.fixtures[0];if(actual.shape!=='box')throw Error('Expected box');
    expect(actual.outline).toBeUndefined();expect(actual.width).toBeCloseTo(next.width);expect(actual.depth).toBeCloseTo(next.depth);expect(actual.height).toBeCloseTo(next.height);
    const poly=fixtureFootprint(store.plan,actual);
    expect(dist(poly[0],poly[1])).toBeCloseTo(actual.width);
    expect(dist(poly[1],poly[2])).toBeCloseTo(actual.depth);
    for(const handle of handlesFor(store.plan,'fixture',f.id))if(handle.kind==='volume-resize'&&!handle.top)expect(poly.some((p,i)=>{const q=poly[(i+1)%poly.length];return Math.hypot((p.x+q.x)/2-handle.x,(p.y+q.y)/2-handle.y)<1e-6;})).toBe(true);
  }
});

it('preserves a short fourth arm extending beyond the host wall face',()=>{
  // The old generous corner tolerance would swallow a real crossing into a T.
  const host={a:{x:-80,y:0},b:{x:80,y:0},d:{x:1,y:0},thickness:8};
  const cross={a:{x:0,y:-12},b:{x:0,y:70},d:{x:0,y:1},thickness:8};
  const out=teeJoins([host,cross],new Set());
  expect(out).toHaveLength(4);
  expect(out.flatMap(w=>[w.a,w.b]).filter(p=>dist(p,{x:0,y:0})<1e-6)).toHaveLength(4);
  expect(out.flatMap(w=>[w.a,w.b]).some(p=>p.x===0&&p.y===-12)).toBe(true);
});

it('does not pull nearby parallel measured faces off their scanned lines',()=>{
  const result=wallsFromScan([
    {...wall(0,0,2,0),normal:{x:0,y:0,z:1}},
    {...wall(2,.15,4,.15),normal:{x:0,y:0,z:1}},
  ],toPlan,8);
  expect(result.walls).toHaveLength(2);
  const ys=result.walls.map(w=>{expect(w.a.y).toBeCloseTo(w.b.y,8);return w.a.y;}).sort((a,b)=>a-b);
  expect(ys[0]).toBeCloseTo(-4,8);expect(ys[1]).toBeCloseTo(.15/.0254-4,8);
});
