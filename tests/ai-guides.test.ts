import { expect, it } from 'vitest';
import { parseAIResponse } from '../src/ai/service';
import { buildGuide, explainSpace } from '../src/core/ai-guides';
import { measureSubject } from '../src/core/ai-followup';
import { createEmptyPlan, HiddenRegionSchema, FixtureSchema, WallSchema, OpeningSchema, CutoutSchema } from '../src/core/plan';

const door={kind:'door',id:'d',guide:'swing'};
const fixture={kind:'fixture',id:'f',guide:'clearance'};
function scene() {
  const plan=createEmptyPlan();
  plan.nodes.push({id:'a',x:0,y:0},{id:'b',x:120,y:0});
  plan.walls.push(WallSchema.parse({id:'w',a:'a',b:'b',kind:'existing',height:96,thickness:4}));
  plan.openings.push(OpeningSchema.parse({id:'d',wallId:'w',type:'door',offset:50,width:32,height:80}));
  plan.fixtures.push(FixtureSchema.parse({id:'f',kind:'new',shape:'box',category:'table',attachment:{kind:'floor'},
    x:50,y:20,z:0,width:12,depth:8,height:30,yaw:Math.PI/2}));
  return plan;
}

it('draws a true quarter circle and checks both handings and vertical overlap',()=>{
  const p=scene(), g=buildGuide(p,door)!;
  expect(g.lines).toHaveLength(26);
  expect(g.lines[0][0].x).toBe(34);
  expect(g.lines[25][0].y).toBeCloseTo(32);
  expect(g.blocker?.id).toBe('f');
  expect(explainSpace(p,door,'Check the door swing')?.reply).toContain('table');
  p.hiddenRegions.push(HiddenRegionSchema.parse({id:'hidden',label:'Hide table',fixtureId:'f',x:50,y:20,z:0,width:12,depth:8,height:30}));
  expect(buildGuide(p,door)?.warning).toBe(false);
  expect(buildGuide(p,fixture)).toBeUndefined();
  p.hiddenRegions=[];
  p.fixtures[0].z=80;
  expect(buildGuide(p,door)?.warning).toBe(false);
  p.fixtures[0].z=0;
  p.openings[0].hinge='b';
  p.openings[0].swing='right';
  const other=buildGuide(p,door)!;
  expect(other.lines[0][0].x).toBe(66);
  expect(other.lines[25][0].y).toBeCloseTo(-32);
  expect(other.warning).toBe(false);
  p.openings[0].type='window';
  expect(buildGuide(p,door)).toBeUndefined();
  expect(explainSpace(p,door,'Check the door swing and move it')).toBeUndefined();
});

it('respects the full leaf height through a cut and skips demolished walls',()=>{
  const p=scene();
  p.fixtures=[];
  p.nodes.push({id:'c',x:0,y:12},{id:'e',x:120,y:12});
  const w=WallSchema.parse({id:'cross',a:'c',b:'e',kind:'existing',height:96,thickness:4});
  p.walls.push(w);
  expect(buildGuide(p,door)?.blocker?.id).toBe('cross');
  p.cutouts.push(CutoutSchema.parse({id:'cut',wallId:'cross',points:[{u:20,v:0},{u:70,v:0},{u:80,v:80},{u:20,v:80}]}));
  expect(buildGuide(p,door)?.warning).toBe(false);
  p.cutouts[0].points[2].v=60;
  expect(buildGuide(p,door)?.warning).toBe(true);
  w.demolish=true;
  expect(buildGuide(p,door)?.warning).toBe(false);
  p.walls[0].demolish=true;
  expect(buildGuide(p,door)).toBeUndefined();
});

it('measures rotated edges and the nearest solid wall at mid-height',()=>{
  const p=scene();
  const focus=measureSubject(p,fixture,'How wide is it?')!.focus[0];
  const width=buildGuide(p,focus)!;
  expect(width.label).toBe(focus.label);
  expect(width.lines[0][1].y-width.lines[0][0].y).toBeCloseTo(12);
  const gap=buildGuide(p,fixture)!;
  expect(gap.anchor.z).toBe(15);
  expect(gap.lines[0][1].x).toBeCloseTo(34);
  p.openings=[];
  expect(buildGuide(p,fixture)?.label).toBe('1\' 0" gap');
  p.walls[0].demolish=true;
  expect(buildGuide(p,fixture)).toBeUndefined();
});

it('binds model focus to the visible preview and ignores supplied geometry',()=>{
  const p=scene(), base=createEmptyPlan();
  const raw=JSON.stringify({reply:'Here',focus:[{...door,lines:[999],label:'100 ft'}]});
  expect(parseAIResponse(raw,base,p)).toMatchObject({result:{focus:[door]}});
  expect(parseAIResponse(raw,base)).toEqual({result:{reply:'Here'}});
  expect(buildGuide(p,{...door,guide:'depth'})).toBeUndefined();
});
