import { describe, expect, it } from 'vitest';
import { CornerPlacement, cornerAtAim, ceilingRay, selectCorner, wallFromCorners } from '../src/lab/reconstruction/corner-wall.js';
import type { MeasuredCorner } from '../src/lab/reconstruction/local-corner.js';
import type { Point, RoomSnapshot } from '../src/lab/reconstruction/room-map.js';

const patch = (y: number, ceiling=true) => ({
  y, ceiling, views: 2,
  points: Array.from({length: 25},(_,i):Point=>[-2+(i%5)*.12,y,-2+Math.floor(i/5)*.12]),
});
const map: RoomSnapshot = {frames:2, observed:[], horizontal:[patch(2.4),patch(.98,false),patch(0,false)],scene:[],meshCount:0};
const origin:Point=[0,1.4,0], first:Point=[-2,2.4,-2], second:Point=[2,2.4,-2];
const aimAt=(p:Point):Point=>{
  const x=p[0]-origin[0],y=p[1]-origin[1],z=p[2]-origin[2],l=Math.hypot(x,y,z);
  return [x/l,y/l,z/l];
};
const hit:Point=[0,0,0];
const measurement=(point:Point,normals:MeasuredCorner['normals']=[[0,1],[1,0]]):MeasuredCorner=>({
  point,normals,views:3,spread:.012,
});
describe('two-corner wall placement',()=>{
  it('only adds after two measured corners, preserving both measured top heights',()=>{
    const controller=new CornerPlacement();
    expect(controller.aim({...map,horizontal:[]},origin,aimAt(first),hit)).toBeNull();
    expect(controller.aim(map,origin,aimAt(first),hit)).not.toBeNull();
    expect(controller.confirm(measurement(first),map,origin)).toBeNull();
    expect(controller.first).toEqual(first);
    const actual:Point=[2,2.415,-2];
    expect(controller.preview(measurement(actual),origin)?.ready).toBe(false);
    const wall=controller.confirm(measurement(actual),map,origin)!;
    expect(wall.ready).toBe(true);
    expect([wall.a,wall.b]).toEqual([[2,-2],[-2,-2]]);
    expect(wall.topEnds).toEqual([actual[1],first[1]]);
    expect(wall.views).toBe(3);
    expect(wall.top.y).toBeCloseTo(2.4075,5);
    expect(wall.bottom.y).toBe(0);
    expect(wall.ends.map(e=>e.kind)).toEqual(['confirmed','confirmed']);
    expect(controller.first).toBeNull();
  });
  it('prefers the broadly observed ceiling to a small higher artifact for search only',()=>{
    const actual={...patch(2.4),views:34,points:Array.from({length: 100},(_,i):Point=>[-2+(i%10)*.12,2.4,-2+Math.floor(i/10)*.12])};
    const artifact={...patch(2.475),views:1};
    const controller=new CornerPlacement();
    expect(controller.aim({...map,horizontal:[artifact,actual]},origin,aimAt(first),hit)).not.toBeNull();
    expect(hit).toEqual(first);
  });
  it('selects the measured intersection by ray proximity, never the search-plane hit',()=>{
    const selected:Point=[0,0,0],aim:Point=[-1.85,2.45,-1.9];
    expect(selectCorner(undefined,origin,aimAt(aim),selected)).toBe(false);
    expect(selectCorner([-.8,2.4,-1.9],origin,aimAt(aim),selected)).toBe(false);
    expect(selectCorner(first,origin,aimAt(aim),selected)).toBe(true);
    expect(selected).toEqual(first);
  });
  it('rejects a diagonal or a different surface, without losing the first selection',()=>{
    const controller=new CornerPlacement();
    controller.confirm(measurement(first),map,origin);
    const diagonal=measurement([2,2.4,2]);
    expect(controller.canSelect(diagonal)).toBe(false);
    expect(controller.preview(diagonal,origin)).toBeNull();
    expect(controller.confirm(diagonal,map,origin)).toBeNull();
    expect(controller.first).toEqual(first);
    const different=measurement(second,[[.707,.707],[-.707,.707]]);
    expect(controller.canSelect(different)).toBe(false);
    expect(controller.confirm(measurement(second),map,origin)).not.toBeNull();
  });
  it('always permits a deliberate ceiling aim without a depth face or visible junction',()=>{
    const controller=new CornerPlacement(),out:Point=[0,0,0];
    const aim:MeasuredCorner={point:[...first],normals:null,source:'aim',views:0,spread:0};
    expect(cornerAtAim(controller,aim,null,origin,aimAt(first),out)).toBe(aim);
    controller.confirm(aim,map,origin);
    // The live aim object is reused each XR frame. A confirmed endpoint must
    // remain immutable while it moves, even across a different wall.
    aim.point[0]=second[0];aim.point[2]=second[2];
    expect(controller.first).toEqual(first);
    const incompatible=measurement(second,[[.707,.707],[-.707,.707]]);
    const rgb:MeasuredCorner={point:[...second],normals:null,source:'rgb',views:3,spread:.01};
    expect(cornerAtAim(controller,aim,rgb,origin,aimAt(second),out)).toBe(rgb);
    expect(controller.preview(rgb,origin)?.ready).toBe(false);
    const wall=controller.confirm(rgb,map,origin)!;
    expect([wall.a,wall.b]).toContainEqual([-2,-2]);
    expect([wall.a,wall.b]).toContainEqual([2,-2]);
    // With two depth-only measurements the contradictory auto-fit is not
    // used; the user's own aimed dot stays available.
    controller.confirm(measurement(first),map,origin);
    expect(cornerAtAim(controller,aim,incompatible,origin,aimAt(second),out)).toBe(aim);
    const direct=controller.confirm(aim,map,origin)!;
    expect([direct.a,direct.b]).toContainEqual([2,-2]);
    aim.point[0]=7;
    expect(controller.pickConfirmed(origin,aimAt(second))?.point).toEqual(second);
  });
  it('allows small local normal differences without moving the measured endpoints',()=>{
    const controller=new CornerPlacement(),a=measurement([-2,2.4,-2],[[0,1],[1,0]]);
    const angle=.11,b=measurement([2,2.4,-1.56],[[-Math.sin(angle),Math.cos(angle)],[1,0]]);
    controller.confirm(a,map,origin);
    const w=controller.confirm(b,map,origin)!;
    expect(w).not.toBeNull();
    expect([w.a,w.b]).toContainEqual([-2,-2]);
    expect([w.a,w.b]).toContainEqual([2,-1.56]);
  });
  it('selects an explicitly confirmed shared corner precisely, and undo releases it',()=>{
    const controller=new CornerPlacement(),a=measurement(first),b=measurement(second);
    controller.confirm(a,map,origin);controller.confirm(b,map,origin);
    expect(controller.pickConfirmed(origin,aimAt(second))).toBe(b);
    expect(controller.pickConfirmed(origin,aimAt([2.3,2.4,-2]))).toBeNull();
    const c=measurement([2,2.4,2]);
    controller.confirm(controller.pickConfirmed(origin,aimAt(second))!,map,origin);
    const wall=controller.confirm(c,map,origin)!;
    expect([wall.a,wall.b]).toContainEqual([2,-2]);
    controller.undo();
    expect(controller.pickConfirmed(origin,aimAt(c.point))).toBeNull();
    expect(controller.pickConfirmed(origin,aimAt(second))).toBe(b);
    controller.undo();
    expect(controller.pickConfirmed(origin,aimAt(second))).toBeNull();
  });
  it('rejects grazing rays and very short walls; cancel is explicit',()=>{
    expect(ceilingRay(origin,[0,0,-1],2.4,hit)).toBeNull();
    expect(ceilingRay(origin,[0,.1,-.995],2.4,hit)).toBeNull();
    const controller=new CornerPlacement();
    controller.confirm(measurement(first),map,origin);
    expect(controller.confirm(measurement([-1.9,2.4,-2]),map,origin)).toBeNull();
    expect(controller.first).toEqual(first);
    expect(controller.cancel()).toBe(true);
    expect(controller.cancel()).toBe(false);
  });
  it('preserves skewed walls and rejects unsupported overhead patches',()=>{
    const controller=new CornerPlacement();
    const remote={...map,horizontal:[{...patch(2.4),points:patch(2.4).points.map(p=>[p[0]+8,p[1],p[2]] as Point)}]};
    expect(controller.aim(remote,origin,aimAt(first),hit)).toBeNull();
    const second:Point=[1.5,2.4,-2.6],l=Math.hypot(3.5,.6);
    const normal:[number,number]=[.6/l,3.5/l];
    controller.confirm(measurement(first,[normal,[1,0]]),map,origin);
    const w=controller.confirm(measurement(second,[normal,[1,0]]),map,origin)!;
    expect(w.n[0]).not.toBe(0);
    expect(w.n[1]).toBeGreaterThan(.9);
    expect([w.a,w.b]).toEqual([[1.5,-2.6],[-2,-2]]);
    expect(wallFromCorners(first,second,{y:0,measured:false},origin,1)?.bottom.measured).toBe(false);
  });
});
