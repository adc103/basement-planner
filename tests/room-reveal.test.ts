import { expect, it } from 'vitest';
import { createEmptyPlan, CutoutSchema, OpeningSchema, WallSchema } from '../src/core/plan';
import { replaceExistingWalls } from '../src/core/ops';
import { importedFaces, sameWallGeometry, RoomReveal, MAX_EDGES, REVEAL_SECONDS } from '../src/core/room-reveal';
import type { ScanWall } from '../src/core/roomScan';
import { INCH_M } from '../src/core/units';
import { shadowOpacity, shadowSpan, SHADOW_LIMIT } from '../src/core/shadow-profile';

const wall: ScanWall = {
  a:{x:0,y:0}, b:{x:168,y:0}, thickness:6, seenSide:{x:84,y:-5},
  openings:[{type:'door',offset:60,width:32,height:80,sill:0},
            {type:'window',offset:115,width:36,height:36,sill:36}],
};

it('rises up the measured face and leaves doors and windows clear', () => {
  const wire = new RoomReveal();
  expect(wire.build([wall],96)).toBe(true);
  expect(wire.frame(0)).toBe(0);
  const p = wire.positions, colors = wire.colors;
  const first = wire.frame(0.15);
  expect(first).toBeGreaterThan(0);
  for (let k=1;k<first*12;k+=3) expect(p[k]/INCH_M).toBeLessThan(17);
  const full = wire.frame(0.89);
  expect(full).toBeGreaterThan(first);
  for (let i=0;i<full;i++) {
    for (let j=0;j<4;j++) {
      const k=i*12+j*3, x=p[k]/INCH_M, y=p[k+1]/INCH_M;
      expect(p[k+2]/INCH_M).toBeCloseTo(-3.4);
      expect(x>44.2 && x<75.8 && y<79.8).toBe(false);
      expect(x>97.2 && x<132.8 && y>36.2 && y<71.8).toBe(false);
    }
  }
  expect(wire.frame(1.22)).toBeLessThan(full);
  expect(wire.positions).toBe(p);
  expect(wire.colors).toBe(colors);
  expect(wire.frame(REVEAL_SECONDS)).toBe(0);
});

it('uses both measured faces on shared walls and never leaves a partial room', () => {
  const wire = new RoomReveal();
  const shared = {...wall,bothFaces:true,seenSide:undefined};
  expect(wire.build([shared],96)).toBe(true);
  const n = wire.frame(0.5);
  const points = wire.positions.subarray(0,n*12);
  expect(points.some((z,i) => i%3===2 && z>0)).toBe(true);
  expect(points.some((z,i) => i%3===2 && z<0)).toBe(true);
  expect(wire.build(Array(16).fill(wall),96)).toBe(true);
  expect(wire.count).toBeLessThanOrEqual(MAX_EDGES);
  expect(wire.build(Array(64).fill(shared),96)).toBe(false);
  expect(wire.frame(0.35)).toBe(0);
  expect(wire.build([],96)).toBe(false);
});

it('widens and lightens floor shadows continuously through the old two-inch cutoff', () => {
  expect(shadowOpacity(0)).toBe(0.55);
  expect(shadowOpacity(2)).toBeGreaterThan(0.3);
  expect(shadowOpacity(1.999)).toBeCloseTo(shadowOpacity(2.001),3);
  for (let z=1; z<=SHADOW_LIMIT; z++) {
    expect(shadowOpacity(z)).toBeLessThan(shadowOpacity(z-1));
    expect(shadowSpan(1,z)).toBeGreaterThan(shadowSpan(1,z-1));
  }
  expect(shadowOpacity(SHADOW_LIMIT)).toBe(0);
  expect(shadowSpan(1,0)).toBeCloseTo(1.15);
  expect(shadowSpan(1,20)).toBeCloseTo(1.23);
});

it('uses matched real pieces after a reimport, skipping demolished, planned and unrelated walls', () => {
  const plan = createEmptyPlan();
  const scan = [{a:{x:0,y:0},b:{x:180,y:0},thickness:4,seenSide:{x:5,y:5}}];
  plan.nodes.push({id:'a',x:0,y:0},{id:'b',x:90,y:0},{id:'c',x:180,y:0},{id:'d',x:90,y:100});
  const real = WallSchema.parse({id:'left',a:'a',b:'b',height:96,thickness:4,kind:'existing',source:'scan'});
  plan.walls.push(real,{...real,id:'right',a:'b',b:'c',demolish:true},
    {...real,id:'planned',a:'b',b:'d',kind:'new',source:'draw'},
    {...real,id:'other',a:'c',b:'d',source:'capture'});
  plan.openings.push(OpeningSchema.parse({id:'new',wallId:'left',type:'door',kind:'new',offset:30,width:24,height:80}));
  plan.cutouts.push(CutoutSchema.parse({id:'cut',wallId:'left',points:[
    {u:50,v:10},{u:80,v:10},{u:80,v:76},{u:65,v:47},{u:50,v:76}]}));
  const imported = new Map<string,number>();
  expect(replaceExistingWalls(plan,scan,96,imported)).toBe(1);
  expect([...imported.keys()].sort()).toEqual(['left','right']);
  const faces = importedFaces(plan,scan,imported);
  expect(faces).toHaveLength(1);
  expect(faces[0].b.x).toBe(90);
  expect(faces[0].openings).toHaveLength(1);
  expect(faces[0].cuts).toHaveLength(1);
  const wire = new RoomReveal();
  expect(wire.build(faces,96)).toBe(true);
  for (const t of [0.25,0.55,0.88]) {
    const n = wire.frame(t);
    expect(n).toBeGreaterThan(0);
    const p = wire.positions;
    for (let i=0; i<n; i++) {
      const k=i*12;
      for (let j=0;j<=20;j++) {
        const a = j/20;
        const x = ((p[k]+p[k+3])*(1-a)+(p[k+6]+p[k+9])*a)/(2*INCH_M);
        const y = ((p[k+1]+p[k+4])*(1-a)+(p[k+7]+p[k+10])*a)/(2*INCH_M);
        if (x>90.01 || (x>18.01 && x<41.99 && y<79.99) ||
            (x>50.01 && x<79.99 && y>10.01 && y<46.99+Math.abs(x-65)*29/15))
          throw Error('reveal crossed empty space at '+x+','+y);
      }
    }
  }
});

it('invalidates an active reveal when wall geometry changes in a preview or undo', () => {
  const plan = createEmptyPlan();
  expect(sameWallGeometry(plan,{...plan,fixtures:[]})).toBe(true);
  for (const key of ['nodes','walls','openings','cutouts'])
    expect(sameWallGeometry(plan,{...plan,[key]:[]})).toBe(false);
});
