import { expect, it, vi } from 'vitest';
import { createPlanSession } from '../src/app/planSession';
import { PlanEditTarget } from '../src/app/edit-target';
import { hitsSwing, materialTakeoff, passageWidth } from '../src/core/takeoff';
import { addOpening, addWallBetween, flipOpening } from '../src/core/ops';
import { setupPlanPage } from '../src/page/plan-page';

function session() {
  const data = new Map<string, string>();
  return createPlanSession({ storage: {
    getItem: k => data.get(k) ?? null,
    setItem: (k, v) => { data.set(k, v); },
  } });
}

const points = (pairs: number[][]) => pairs.map(([x,y]) => ({x,y}));

it('finds posts between samples and excludes tangent or opposite-side boxes', () => {
  const hits = (x: number, y: number) => hitsSwing(
    points([[x-3,y-3],[x+3,y-3],[x+3,y+3],[x-3,y+3]]),
    {x:0,y:0}, {x:1,y:0}, {x:0,y:1}, 36);
  for (const [x,y] of [[21,32],[25,29],[29,25],[32,21]]) expect(hits(x,y)).toBe(true);
  expect(hits(39,0)).toBe(false);
  expect(hits(18,-5)).toBe(false);
});

it('measures turns, unnamed areas and obstruction clearance', () => {
  const turn = points([[0,0],[32,0],[32,88],[90,88],[90,120],[0,120]]);
  expect(passageWidth(turn)).toBe(32);
  expect(passageWidth(points([[0,0],[48,0],[48,120],[0,120]]),
    points([[0,10],[16,10],[16,50],[0,50]]))).toBe(32);
  expect(passageWidth(points([[0,0],[67,0],[67,160],[0,160]]),
    points([[12,90],[55,90],[55,120],[12,120]]))).toBe(Infinity);
  const s = session();
  const p = points([[0,0],[36,0],[36,120],[0,120]]);
  s.store.edit('passage', d => {
    p.forEach((a,i) => addWallBetween(d,a,p[(i+1)%4],{height:96,thickness:4}));
  });
  expect(materialTakeoff(s.store.plan).narrowHallways[0]?.clearIn).toBeCloseTo(32);
  s.dispose();
});

it('changes hinge and opening side independently', () => {
  const s = session();
  s.store.edit('wall', d => void addWallBetween(d,{x:0,y:0},{x:120,y:0},{height:96,thickness:4}));
  s.store.edit('door', d => void addOpening(d,{wallId:d.walls[0].id,type:'door',offset:48,width:36,height:80}));
  const door = s.store.plan.openings[0];
  s.store.edit('hinge', d => flipOpening(d,door.id,'hinge'));
  expect(s.store.plan.openings[0].hinge).not.toBe(door.hinge);
  expect(s.store.plan.openings[0].swing).toBe(door.swing);
  s.store.edit('swing', d => flipOpening(d,door.id,'swing'));
  expect(s.store.plan.openings[0].hinge).not.toBe(door.hinge);
  expect(s.store.plan.openings[0].swing).not.toBe(door.swing);
  s.dispose();
});

it('keeps checklist changes and manual edits in the same history', () => {
  const s = session(), target = new PlanEditTarget(s);
  s.review.propose(s.store.plan, {summary:'Partitions', changes:[0,120].map(y => ({
    kind:'addWall', a:{x:0,y}, b:{x:120,y}, height:96,
  }))});
  target.edit('raise', d => { d.walls[0].height = 100; });
  target.toggleChange(1,false);
  expect(s.review.keptCount).toBe(1);
  expect(target.plan.walls[0].height).toBe(100);
  target.undo();
  expect(s.review.keptCount).toBe(2);
  target.undo();
  expect(target.plan.walls[0].height).toBe(96);
  target.redo();
  target.redo();
  expect(target.plan.walls).toHaveLength(1);
  expect(target.plan.walls[0].height).toBe(100);
  expect(s.store.plan.walls).toHaveLength(0);
  s.dispose();
});

it('round trips variants, recovers after reset and rejects malformed backups atomically', () => {
  const a = session(), b = session();
  const sibling = a.savePlanAsVariant({...a.store.plan,name:'Office'},'Office');
  const file = a.exportLayouts();
  a.startOver();
  a.restoreBackup('start-over');
  expect(a.readLayoutVariants().list).toHaveLength(2);
  b.importJson(file);
  const broken = JSON.parse(file);
  broken.layouts.list[1].plan = {};
  expect(() => b.importJson(JSON.stringify(broken))).toThrow();
  expect(b.openLayoutVariant(sibling.id)).toBe('Office');
  expect(b.store.plan.name).toBe('Office');
  a.dispose();
  b.dispose();
});

it('defers queued redraws during XR and refreshes once on exit', () => {
  vi.useFakeTimers();
  const s = session();
  const doc = new EventTarget() as Document;
  const draw = vi.fn();
  const box = {set innerHTML(value: string) { draw(value); }};
  doc.getElementById = id => (id === 'plan-svg' ? box : new EventTarget()) as HTMLElement;
  const dispose = setupPlanPage(s,doc);
  try {
    s.store.edit('name', d => { d.name = 'First'; });
    doc.dispatchEvent(new Event('planner-xr-start'));
    vi.advanceTimersByTime(250);
    s.store.edit('name', d => { d.name = 'Second'; });
    vi.advanceTimersByTime(250);
    expect(draw).toHaveBeenCalledTimes(1);
    doc.dispatchEvent(new Event('planner-xr-end'));
    expect(draw).toHaveBeenCalledTimes(2);
  } finally {
    dispose();
    s.dispose();
    vi.useRealTimers();
  }
});
