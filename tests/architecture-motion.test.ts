import { ArchitectureMotion } from '../src/plan/architecture-motion.js';
import { revealSweep, CapSweep } from '../src/plan/surface-sweep.js';
import { BufferAttribute, BufferGeometry, Mesh, LineSegments } from '@iwsdk/core';
import { planSpace } from '../src/app/plan-space.js';
import { prismEdges, prismPositions } from '../src/core/prismMesh.js';
import { IDENTITY } from '../src/core/alignment.js';
import { describe, expect, it } from 'vitest';
import { architecturalEdit, TriangleSweep } from '../src/core/architecture-motion.js';
import { createEmptyPlan, WallSchema, OpeningSchema, RoomSchema, CutoutSchema } from '../src/core/plan.js';

function fixture(kind: 'new' | 'existing') {
  const p=createEmptyPlan();
  p.nodes.push({id:'a',x:0,y:0},{id:'b',x:100,y:0});
  p.walls.push(WallSchema.parse({id:'w',a:'a',b:'b',kind,height:96,thickness:4}));
  return p;
}

describe('architectural edits',()=>{
  it('reverses planned creation, ignoring real walls and split segments',()=>{
    const p=fixture('new'), empty={...p,walls:[]};
    expect(architecturalEdit(empty,p)?.kind).toBe('rise');
    expect(architecturalEdit(p,empty)?.kind).toBe('remove');
    const real=fixture('existing');
    expect(architecturalEdit({...real,walls:[]},real)).toBeUndefined();
    const w=p.walls[0];
    expect(architecturalEdit(p,{...p,walls:[{...w,b:'c'},{...w,id:'x',a:'c'}]})).toBeUndefined();
  });
  it('only traces new openings, including reverse history',()=>{
    const p=fixture('existing');
    const o=OpeningSchema.parse({id:'d',wallId:'w',type:'door',offset:40,width:30,height:80});
    const q={...p,openings:[o]};
    expect(architecturalEdit(p,q)).toMatchObject({kind:'trace',id:'d',reverse:false});
    expect(architecturalEdit(q,p)).toMatchObject({kind:'trace',id:'d',reverse:true});
    expect(architecturalEdit(p,{...p,openings:[{...o,kind:'existing'}]})).toBeUndefined();
  });
  it('gives a removed wall priority over its cutouts',()=>{
    const p=fixture('existing');
    const q={...p,walls:[{...p.walls[0],demolish:true}]};
    expect(architecturalEdit(p,q)).toMatchObject({kind:'trace',id:'w',reverse:false});
    expect(architecturalEdit(q,p)).toMatchObject({reverse:true});
    const cut=CutoutSchema.parse({id:'c',wallId:'w',points:[{u:0,v:0},{u:3,v:0},{u:1,v:2}]});
    expect(architecturalEdit(p,{...p,cutouts:[cut]})).toMatchObject({id:'c',outline:cut.points});
    expect(architecturalEdit(q,{...q,cutouts:[cut]})).toBeUndefined();
  });
  it('uses room seeds and reverses a cleared floor',()=>{
    const p=fixture('new');
    p.rooms.push(RoomSchema.parse({id:'r',name:'Office',seed:{x:11,y:33}}));
    const q={...p,rooms:[{...p.rooms[0],finish:'tile' as const}]};
    expect(architecturalEdit(p,q)).toEqual({kind:'floor',x:11,z:33,retreat:false});
    expect(architecturalEdit(q,p)).toMatchObject({retreat:true});
  });
});

describe('triangle sweep',()=>{
  const sweep=new TriangleSweep(), out=new Float32Array(81), tex=new Float32Array(54);
  it('clips only within the original cap triangle',()=>{
    const p=[0,0,1, 4,0,1, 0,4,1];
    expect(sweep.clip(p,null,0,0,0,-1,out,null,0)).toBe(0);
    expect(sweep.clip(p,null,0,0,0,2,out,null,0)).toBe(6);
    for(let i=0;i<18;i+=3) {
      expect(out[i+1]).toBeLessThanOrEqual(2);
      expect(out[i]+out[i+1]).toBeLessThanOrEqual(4);
      expect(out[i+2]).toBe(1);
    }
    expect(sweep.clip(p,null,0,0,0,4,out,null,0)).toBe(3);
  });
  it('preserves floor UVs even when all three vertices are outside the wave',()=>{
    const p=[-5,0,-5,5,0,-5,0,0,5], uv=[-10,-10,10,-10,0,10];
    const n=sweep.clip(p,uv,0,0,0,1,out,tex,0);
    expect(n).toBe(18);
    for (let i=0;i<n;i++) {
      expect(tex[i*2]).toBeCloseTo(2*out[i*3]);
      expect(tex[i*2+1]).toBeCloseTo(2*out[i*3+2]);
    }
  });
});

it('isolates every block of a new wall from its neighbor in both merged buffers',()=>{
  const poly=[{x:0,y:0},{x:2,y:0},{x:2,y:1},{x:0,y:1}];
  const prism={poly,z0:0,z1:40,wallId:'w'};
  const adjacent={...prism,wallId:'adjacent'};
  const blocks=[prism,{...prism,z0:70,z1:96}];
  for (const build of [prismPositions,prismEdges]) {
    const ranges=new Map<string,[number,number]>();
    const all=build([adjacent,...blocks],IDENTITY,0,ranges);
    const [from,to]=ranges.get('w')!;
    expect(from).toBe(build([adjacent],IDENTITY).length);
    expect(all.slice(from,to)).toEqual(build(blocks,IDENTITY));
  }
});

it('restores both borrowed geometry buffers when an undo interrupts the rise',()=>{
  const motion=new ArchitectureMotion();
  const plan=fixture('new'), empty={...plan,walls:[]};
  const step=(p:typeof plan)=>motion.begin(p,1/90,90,true,'solid',true,true,true,true);
  const layer={mesh:new Mesh(),edges:new LineSegments()};
  const coords=[1,3,1,1,0,1,2,2,2];
  for (const obj of [layer.mesh,layer.edges]) {
    obj.geometry.setAttribute('position',new BufferAttribute(new Float32Array(coords),3));
    obj.geometry.userData.wallRanges=new Map([['w',[0,6]]]);
  }
  step(empty);
  motion.bind(step(plan)!,layer,[]);
  motion.tick(1/90);
  expect(layer.mesh.geometry.getAttribute('position').getY(0)).toBeLessThan(3);
  expect(layer.edges.geometry.getAttribute('position').getY(2)).toBe(2);
  step(empty);
  for (const obj of [layer.mesh,layer.edges]) {
    expect(Array.from(obj.geometry.getAttribute('position').array)).toEqual(coords);
    obj.geometry.dispose();
  }
  motion.reset();
});

it('keeps hidden real outlines off and restores full caps on late frames',()=>{
  const motion=new ArchitectureMotion(), p=fixture('existing');
  const removed={...p,walls:[{...p.walls[0],demolish:true}]};
  const step=(plan:typeof p,dt=1/90)=>motion.begin(plan,dt,90,true,'solid',true,false,true,true);
  const before=planSpace.children.length;
  step(p);
  step(removed);
  motion.tick(.22);
  expect(planSpace.children.length).toBe(before);
  expect(revealSweep.plan).toBe(removed);
  expect(revealSweep.progress).toBeGreaterThan(0);
  expect(revealSweep.progress).toBeLessThan(1);
  const cap=new BufferGeometry().setAttribute('position',new BufferAttribute(new Float32Array([0,0,0,2,0,0,0,2,0]),3));
  const sweep=new CapSweep();
  expect(sweep.slice(cap,1).drawRange.count).toBe(6);
  expect(cap.getAttribute('position').count).toBe(3);
  for(let i=0;i<3;i++) step(removed,.021);
  expect(revealSweep.plan).toBeNull();
  expect(revealSweep.progress).toBe(1);
  cap.dispose();
  sweep.geometry.dispose();
  motion.reset();
});
