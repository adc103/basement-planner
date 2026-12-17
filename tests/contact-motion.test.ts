import { expect, it } from 'vitest';
import { ContactMotion, CONTACT_COUNT, MotionBudget } from '../src/core/contact-motion';
import { createEmptyPlan, WallSchema, CutoutSchema, OpeningSchema } from '../src/core/plan';
import { pickWall, type WallPick } from '../src/core/pick';
import { IDENTITY } from '../src/core/alignment';

const wall = WallSchema.parse({id:'wall',a:'a',b:'b',kind:'existing',height:96,thickness:4});
const hit: WallPick = {wall, along:45, height:45, length:100, normal:{x:0,y:0,z:1}, distance:2};
function room() {
  const plan = createEmptyPlan();
  plan.walls.push(wall);
  plan.nodes.push({id:'a',x:0,y:0},{id:'b',x:100,y:0});
  return plan;
}

it('reveals from the hit, stays fixed to the wall and stops uploading at rest', () => {
  const m = new ContactMotion(), plan = room(), buffer = m.dots;
  m.update(plan, hit, 1/90);
  const first = m.count;
  expect(first).toBeGreaterThan(0);
  for (let i=0;i<30;i++) m.update(plan,hit,1/90);
  expect(m.count).toBeGreaterThan(first);
  expect(m.count).toBeLessThanOrEqual(CONTACT_COUNT);
  expect(m.update(plan,hit,1/90)).toBe(false);
  expect(m.update(plan,{...hit,along:47.3},1/90)).toBe(true);
  expect(m.dots).toBe(buffer);
  for (let i=0;i<m.count;i++) expect(m.dots[i*3] % 2.25).toBe(0);
  m.reset();
  m.update(plan,hit,1/90);
  expect(m.count).toBe(first);
});

it('keeps the dots on solid areas, within the physical wall', () => {
  const m = new ContactMotion(), plan = room();
  plan.openings.push(OpeningSchema.parse({id:'o',wallId:'wall',type:'door',offset:18,width:24,height:80,sill:0,kind:'existing'}));
  plan.cutouts.push(CutoutSchema.parse({id:'c',wallId:'wall',points:[{u:2,v:0},{u:4,v:0},{u:4,v:20},{u:2,v:20}]}));
  const edge = {...hit,along:4.5,height:2};
  for(let i=0;i<30;i++) m.update(plan,edge,1/90);
  expect(m.count).toBeGreaterThan(0);
  for (let i=0;i<m.count;i++) {
    expect(m.dots[i*3]).toBe(4.5);
    expect(m.dots[i*3+1]).toBeGreaterThan(0);
  }
});

it('backs off for repeated missed frames and sustained slowdown, with hysteresis at 72 and 90 Hz', () => {
  for (const hz of [72,90]) {
    const budget = new MotionBudget();
    for(let i=0;i<100;i++) expect(budget.step(1/hz,hz)).toBe(true);
    expect(budget.step(2/hz,hz)).toBe(true);
    budget.step(2/hz,hz);
    expect(budget.step(2/hz,hz)).toBe(false);
    for(let i=0;i<hz;i++) expect(budget.step(1/hz,hz)).toBe(false);
    for(let i=0;i<=hz;i++) budget.step(1/hz,hz);
    expect(budget.step(1/hz,hz)).toBe(true);
    for(let i=0;i<12;i++) budget.step(1.2/hz,hz);
    expect(budget.step(1/hz,hz)).toBe(false);
  }
});

it('keeps both wall normals, range limits, and surface-only opening rejection', () => {
  const plan = room();
  for(const side of [-1,1]){
    const ray = {origin:{x:1.27,y:1,z:side},dir:{x:0,y:0,z:-side}};
    const surface = pickWall(plan,IDENTITY,ray);
    expect(surface?.normal.z).toBe(side);
    expect(surface?.along).toBeCloseTo(50);
    expect(pickWall(plan,IDENTITY,ray,0.9)).toBeNull();
  }
  plan.openings.push(OpeningSchema.parse({id:'o',wallId:'wall',type:'door',offset:50,width:32,height:80,sill:0,kind:'existing'}));
  const ray = {origin:{x:1.27,y:1,z:1},dir:{x:0,y:0,z:-1}};
  expect(pickWall(plan,IDENTITY,ray)?.opening?.id).toBe('o');
  expect(pickWall(plan,IDENTITY,ray,20,false,()=>true)).toBeNull();
});

it('retires the full halo on a planned wall, a demolition or an edited cut', () => {
  const m = new ContactMotion(), plan = room();
  for (const blocked of [{...wall,kind:'new' as const}, {...wall,demolish:true}]) {
    m.update(plan,hit,1/60);
    expect(m.count).toBeGreaterThan(0);
    m.update(plan,{...hit,wall:blocked},1/60);
    expect(m.count).toBe(0);
  }
  const cut = CutoutSchema.parse({id:'cut',wallId:wall.id,points:[
    {u:45.05,v:40},{u:50,v:45},{u:45.05,v:50}]});
  const after = {...plan, cutouts:[cut]};
  for (let i=0;i<30;i++) m.update(after,hit,1/90);
  expect(m.count).toBeGreaterThan(0);
  for (let i=0;i<m.count;i++)
    expect(m.dots[3*i]===45 && m.dots[3*i+1]===45).toBe(false);
  m.update(after,{...hit,along:45.1},1/90);
  expect(m.count).toBe(0);
  m.update(plan,hit,1/90);
  expect(m.count).toBeGreaterThan(0);
  for (const kind of ['existing','new']) {
    const opening = OpeningSchema.parse({id:'o',kind,wallId:wall.id,type:'opening',offset:45,width:32,height:80});
    m.update({...plan,openings:[opening]},hit,1/90);
    expect(m.count).toBe(0);
  }
});
