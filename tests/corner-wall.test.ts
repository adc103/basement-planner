import { describe, expect, it } from 'vitest';
import { CornerPlacement, ceilingRay, cornerHint, wallFromCorners } from '../src/lab/reconstruction/corner-wall.js';
import type { Point, RoomSnapshot } from '../src/lab/reconstruction/room-map.js';

const patch = (y: number, ceiling=true) => ({
  y, ceiling, views: 2,
  points: Array.from({length: 25},(_,i):Point=>[-2+(i%5)*.12,y,-2+Math.floor(i/5)*.12]),
});
const map: RoomSnapshot = {frames:2, walls:[], horizontal:[patch(2.4),patch(.98,false),patch(0,false)],scene:[],meshCount:0};
const origin:Point=[0,1.4,0], first:Point=[-2,2.4,-2], second:Point=[2,2.4,-2];
const aimAt=(p:Point):Point=>{
  const x=p[0]-origin[0],y=p[1]-origin[1],z=p[2]-origin[2],l=Math.hypot(x,y,z);
  return [x/l,y/l,z/l];
};
const hit:Point=[0,0,0];
describe('two-corner wall placement',()=>{
  it('only adds after two clicks, using measured ceiling and exact pointer intersections',()=>{
    const controller=new CornerPlacement();
    expect(controller.aim({...map,horizontal:[]},origin,aimAt(first),hit)).toBeNull();
    expect(controller.first).toBeNull();
    expect(controller.aim(map,origin,aimAt(first),hit)).not.toBeNull();
    expect(controller.confirm(hit,map,origin)).toBeNull();
    expect(controller.first).toEqual(first);
    // A subsequent frame reports a corrupted ceiling. The first click has
    // already set the height; it cannot move or rotate the unfinished wall.
    const later={...map,horizontal:[patch(2.25)]};
    expect(controller.aim(later,origin,aimAt(second),hit)).not.toBeNull();
    expect(controller.preview(hit,origin)?.ready).toBe(false);
    const wall=controller.confirm(hit,later,origin)!;
    expect(wall.ready).toBe(true);
    expect([wall.a,wall.b]).toEqual([[2,-2],[-2,-2]]);
    expect(wall.n[0]).toBeCloseTo(0);expect(wall.n[1]).toBeCloseTo(1);
    expect(wall.d).toBe(-2);
    expect(wall.top.y).toBe(2.4);
    expect(wall.bottom.y).toBe(0);
    expect(wall.ends.map(e=>e.kind)).toEqual(['confirmed','confirmed']);
    expect(controller.first).toBeNull();
  });
  it('prefers the broadly observed ceiling to a small higher artifact, as in a real Quest recording',()=>{
    const actual={...patch(2.4),views:34,points:Array.from({length: 100},(_,i):Point=>[-2+(i%10)*.12,2.4,-2+Math.floor(i/10)*.12])};
    const artifact={...patch(2.475),views:1};
    const controller=new CornerPlacement();
    expect(controller.aim({...map,horizontal:[artifact,actual]},origin,aimAt(first),hit)).not.toBeNull();
    expect(hit).toEqual(first);
  });
  it('a wrong automatic corner can be shown without changing the selected endpoint',()=>{
    const wrong=wallFromCorners([-1.8,2.4,-1.9],[1.7,2.4,-1.9],{y:0,measured:true},origin,99)!;
    wrong.views=2;
    wrong.ends[0].kind=wrong.ends[1].kind='intersection';
    const m={...map,walls:[wrong]}, controller=new CornerPlacement(), ghost:Point=[0,0,0];
    controller.aim(m,origin,aimAt(first),hit);
    expect(cornerHint(m,hit,ghost)).toBe(true);
    expect(ghost).toEqual([-1.8,2.4,-1.9]);
    controller.confirm(hit,m,origin);
    expect(controller.first).toEqual(first);
    controller.aim(m,origin,aimAt(second),hit);
    const w=controller.confirm(hit,m,origin)!;
    expect([w.a,w.b]).toEqual([[2,-2],[-2,-2]]);
  });
  it('rejects grazing rays and very short walls; a bad second click does not lose the first',()=>{
    expect(ceilingRay(origin,[0,0,-1],2.4,hit)).toBeNull();
    expect(ceilingRay(origin,[0,.1,-.995],2.4,hit)).toBeNull();
    const controller=new CornerPlacement();
    controller.confirm(first,map,origin);
    expect(controller.confirm([-1.9,2.4,-2],map,origin)).toBeNull();
    expect(controller.first).toEqual(first);
    expect(controller.cancel()).toBe(true);
    expect(controller.first).toBeNull();
    expect(controller.cancel()).toBe(false);
  });
  it('preserves skewed walls and rejects unsupported overhead patches',()=>{
    const controller=new CornerPlacement();
    const remote={...map,horizontal:[{...patch(2.4),points:patch(2.4).points.map(p=>[p[0]+8,p[1],p[2]] as Point)}]};
    expect(controller.aim(remote,origin,aimAt(first),hit)).toBeNull();
    const w=wallFromCorners(first,[1.5,2.4,-2.6],{y:0,measured:false},origin,1)!;
    expect(w.n[0]).not.toBe(0);
    expect(w.n[1]).toBeGreaterThan(.9);
    expect([w.a,w.b]).toEqual([[1.5,-2.6],[-2,-2]]);
    expect(w.bottom.measured).toBe(false);
  });
});
