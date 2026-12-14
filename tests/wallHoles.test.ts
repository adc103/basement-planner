import { createEmptyPlan } from '../src/core/plan';
import { addWallBetween,addCutout } from '../src/core/ops';
import { PlanStore } from '../src/core/store';
import { handlesFor } from '../src/core/handles';
import { wallFootprints,footprintFacePoint } from '../src/core/wallGeometry';
import { describe, expect, it } from 'vitest';
import { holedWallTriangles } from '../src/core/wallHoles';
import type { WallFootprint } from '../src/core/wallGeometry';

// A 100 in long, 4 in thick, 96 in tall wall along +x.
const fp: WallFootprint = {
  wallId: 'w', a: { x: 0, y: 0 }, b: { x: 100, y: 0 }, dir: { x: 1, y: 0 }, normal: { x: 0, y: 1 }, length: 100, half: 2,
  leftA: { x: 0, y: 2 }, leftB: { x: 100, y: 2 }, rightB: { x: 100, y: -2 }, rightA: { x: 0, y: -2 },
};
/** Area of the left face (y = +2) that is solid, sq in. */
function leftFaceArea(tris: ReturnType<typeof holedWallTriangles>): number {
  let a = 0;
  for (let i = 0; i < tris.length; i += 3) {
    const [p, q, r] = [tris[i]!, tris[i + 1]!, tris[i + 2]!];
    if (![p, q, r].every((t) => Math.abs(t.p.y - 2) < 1e-9)) continue;
    a += Math.abs((q.p.x - p.p.x) * (r.h - p.h) - (r.p.x - p.p.x) * (q.h - p.h)) / 2;
  }
  return a;
}

describe('a wall with holes through it', () => {
  it('a triangle hole leaves the rest of the face', () => {
    const tris = holedWallTriangles(fp, 96, [[{ u: 20, v: 10 }, { u: 60, v: 10 }, { u: 40, v: 50 }]]);
    expect(leftFaceArea(tris)).toBeCloseTo(100 * 96 - 800, 4);
  });
  it('a concave hole and a door, together', () => {
    const L = [{ u: 10, v: 10 }, { u: 40, v: 10 }, { u: 40, v: 20 }, { u: 20, v: 20 }, { u: 20, v: 40 }, { u: 10, v: 40 }];
    const door = [{ u: 60, v: 0 }, { u: 92, v: 0 }, { u: 92, v: 80 }, { u: 60, v: 80 }];
    const tris = holedWallTriangles(fp, 96, [L, door]);
    expect(leftFaceArea(tris)).toBeCloseTo(100 * 96 - (30 * 10 + 10 * 20) - 32 * 80, 4);
  });
  it('overlapping holes count once', () => {
    const a = [{ u: 10, v: 10 }, { u: 50, v: 10 }, { u: 50, v: 50 }, { u: 10, v: 50 }];
    const b = [{ u: 30, v: 10 }, { u: 70, v: 10 }, { u: 70, v: 50 }, { u: 30, v: 50 }];
    expect(leftFaceArea(holedWallTriangles(fp, 96, [a, b]))).toBeCloseTo(100 * 96 - 60 * 40, 4);
  });
});

it('uses the footprint face line for all cutout jamb vertices and handles',()=>{
 const s=new PlanStore(createEmptyPlan());let id='',wid='';s.edit('seed',d=>{wid=addWallBetween(d,{x:10,y:10},{x:130,y:80},{kind:'existing',height:96,thickness:8})!;addWallBetween(d,{x:130,y:80},{x:130,y:180},{height:96,thickness:6});id=addCutout(d,wid,[{u:20,v:20},{u:60,v:20},{u:60,v:50},{u:20,v:50}])!;});
 const fp=wallFootprints(s.plan).get(wid)!,cut=s.plan.cutouts.find(c=>c.id===id)!;const vertices=holedWallTriangles(fp,96,[cut.points]).filter(v=>v.holeIndex===0);
 for(const side of [-1,1] as const){for(const q of cut.points){const p=footprintFacePoint(fp,q.u,side);expect(vertices.some(v=>Math.hypot(v.p.x-p.x,v.p.y-p.y,v.h-q.v)<1e-4)).toBe(true);expect(handlesFor(s.plan,'cutout',id,side).some(h=>Math.hypot(h.x-p.x,h.y-p.y,h.z-q.v)<1e-4)).toBe(true);}}
});


it('shares exact sloped jamb vertices with rendered cutout edges and selection segments',async()=>{
 const {holeOutlineSegments}=await import('../src/core/wallHoles');
 const {cutoutEdges}=await import('../src/plan/plan-view');
 const {IDENTITY,planToWorld}=await import('../src/core/alignment');
 const {INCH_M}=await import('../src/core/units');
 const store=new PlanStore(createEmptyPlan());let id='',wid='';
 store.edit('wall',d=>{wid=addWallBetween(d,{x:10,y:10},{x:150,y:70},{kind:'existing',height:96,thickness:8})!;id=addCutout(d,wid,[{u:20,v:15},{u:70,v:20},{u:50,v:65}])!;});
 const plan=store.plan,fp=wallFootprints(plan).get(wid)!,cut=plan.cutouts.find(c=>c.id===id)!;
 const jamb=holedWallTriangles(fp,96,[cut.points]).filter(v=>v.holeIndex===0);
 const edges=cutoutEdges(plan,IDENTITY,id),selection=holeOutlineSegments(fp,cut.points,true).flat();
 const has=(v:{p:{x:number;y:number};h:number})=>jamb.some(q=>Math.hypot(q.p.x-v.p.x,q.p.y-v.p.y,q.h-v.h)<1e-4);
 expect(selection.every(has)).toBe(true);
 for(const v of selection){
   const p=planToWorld(IDENTITY,v.p);
   let match=false;for(let i=0;i<edges.length;i+=3)if(Math.hypot(edges[i]-p.x,edges[i+1]-v.h*INCH_M,edges[i+2]-p.z)<1e-4*INCH_M)match=true;
   expect(match).toBe(true);
 }
 for(const side of [-1,1] as const)for(const h of handlesFor(plan,'cutout',id,side))if(h.kind==='cutout-vertex')expect(has({p:h,h:h.z})).toBe(true);
});

it('shows the same nominal jamb on a selected cutout even with a scan reveal active',async()=>{
  const {showCutoutTrim}=await import('../src/plan/plan-view');
  expect(showCutoutTrim('cut','cut',false,true,false)).toBe(true);
  expect(showCutoutTrim('cut',null,false,true,false)).toBe(true);
  expect(showCutoutTrim('cut','',false,true,true)).toBe(false);
  expect(showCutoutTrim('cut','',false,false,true)).toBe(true);
});
