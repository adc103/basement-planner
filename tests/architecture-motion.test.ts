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
