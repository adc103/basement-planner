import { expect, it } from 'vitest';
import { general, startersFor } from '../src/core/ai-starters';
import { createEmptyPlan, WallSchema, CutoutSchema, OpeningSchema } from '../src/core/plan';

it('distinguishes planned, existing, removed and stale walls', () => {
  const plan = createEmptyPlan();
  const wall = WallSchema.parse({ id:'w', a:'a', b:'b', kind:'new', height:96, thickness:4 });
  plan.walls.push(wall);
  const suggestions = () => startersFor(plan,'wall','w',0,0,0);
  expect(suggestions().title).toContain('planned');
  wall.kind = 'existing';
  expect(suggestions().title).toContain('existing');
  wall.demolish = true;
  expect(suggestions().title).toContain('removal');
  expect(suggestions().actions.join(' ')).not.toContain('paint');
  plan.walls = [];
  expect(suggestions()).toBe(general);
});

it('prefers attached or marked context to a background selection', () => {
  const plan = createEmptyPlan();
  plan.openings.push(OpeningSchema.parse({ id:'d',wallId:'w',type:'door',offset:32,width:28,height:80 }));
  expect(startersFor(plan,'door','d',0,0,0).actions[2]).toContain('swing');
  expect(startersFor(plan,'door','d',0,0,1).title).toContain('spot');
  expect(startersFor(plan,'door','d',0,1,1).title).toContain('reference');
  expect(startersFor(plan,'door','d',2,0,1).title).toContain('photos');
  plan.cutouts.push(CutoutSchema.parse({id:'c',wallId:'w',points:[{u:0,v:0},{u:10,v:5},{u:0,v:15}]}));
  expect(startersFor(plan,'cutout','c',0,0,0).title).toContain('cutout');
});
