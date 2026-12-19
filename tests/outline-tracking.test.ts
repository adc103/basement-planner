import {it,expect} from 'vitest';
import {MeasurementEdit,measurementPath} from '../src/core/measurement';
import {ObjectMemory} from '../src/core/object-memory';
import {OutlineCheck,edgeShift} from '../src/core/outline-tracking';
import {INCH_M} from '../src/core/units';
import type {Frame} from '../src/core/photo-measure';

const corners=[{x:-10,y:-8,z:16},{x:10,y:-8,z:16},{x:10,y:8,z:16},{x:-10,y:8,z:16}];
function view(eye:number,offset=0){
  const w=256;
  const f:Frame={width:w,height:w,mm:new Uint16Array(w*w),registered:true,epoch:0,time:0,
    transform:{theta:0,tx:0,tz:0},pose:[1,0,0,0,0,0,-1,0,0,1,0,0,eye*INCH_M,64*INCH_M,0,1],
    projection:[2,0,0,0,0,2,0,0,0,0,-1,-1,0,0,-.1,0]};
  for(let i=0;i<w*w;i++){
    const x=eye+48*((i%w+.5)/w-.5),y=48*((Math.floor(i/w)+.5)/w-.5);
    f.mm[i]=Math.round((Math.abs(x-offset)<10&&Math.abs(y)<8?48:64)*INCH_M*1000);
  }
  return f;
}
function object(points=corners){
  const shape=measurementPath(points,true,'fitted',0)!;
  shape.subject='Coffee table';
  return new MeasurementEdit(shape);
}
it('waits for independent views, ignores duplicate poses and corrects only once',()=>{
  const check=new OutlineCheck(),{shape}=object();
  expect(check.observe(view(-4,1),shape)).toBeUndefined();
  expect(check.observe(view(-3,1),shape)).toBeUndefined();
  const delta=check.observe(view(5,1),shape)!;
  expect(delta.x).toBeCloseTo(1,0);
  expect(Math.abs(delta.y)).toBeLessThan(.3);
  expect(delta.z).toBeCloseTo(0);
  expect(check.observe(view(12,1),shape)).toBeUndefined();
});
it('rejects holes, incompatible views, open paths and user edits',()=>{
  const f=view(0),check=new OutlineCheck(),edit=object();
  f.mm.fill(0);
  expect(edgeShift(f,corners)).toBeUndefined();
  expect(check.observe(view(-4,1),edit.shape)).toBeUndefined();
  expect(check.observe(view(4,-1),edit.shape)).toBeUndefined();
  expect(check.observe(view(11,1),measurementPath(corners)!)).toBeUndefined();
  edit.move(0,{...corners[0],x:-11});
  expect(check.observe(view(11,1),edit.shape)).toBeUndefined();
});
it('matches only fresh same-plan named geometry across winding and starting corner changes',()=>{
  const data=new Map<string,string>();
  const cache={getItem:(k:string)=>data.get(k)??null,setItem:(k:string,v:string)=>{data.set(k,v);},removeItem:(k:string)=>{data.delete(k);}};
  const memory=new ObjectMemory(cache,'A'),first=object();
  first.move(1,{...corners[1],x:11});
  memory.remember(first);
  const next=new ObjectMemory(cache,'A'),fresh=object([corners[2],corners[1],corners[0],corners[3]]);
  expect(new ObjectMemory(cache,'B').restore(fresh)).toBe(false);
  expect(next.restore(object(corners.map(p=>({...p,x:p.x+8}))))).toBe(false);
  const other=object();other.shape.subject='Stool';
  expect(next.restore(other)).toBe(false);
  expect(next.restore(fresh)).toBe(true);
  expect(fresh.shape.points[1].x).toBe(11);
  fresh.undo();
  expect(fresh.shape.points[1].x).toBe(10);
  next.clear();
  expect(new ObjectMemory(cache,'A').restore(object())).toBe(false);
});

it('handles a vertical face without assuming a floor or top',()=>{
  const f=view(0,1);
  f.pose=[1,0,0,0,0,1,0,0,0,0,1,0,0,0,64*INCH_M,1];
  const panel=corners.map(({x,y,z})=>({x,y:z,z:-y}));
  const delta=edgeShift(f,panel)!;
  expect(delta.x).toBeCloseTo(1,0);
  expect(delta.y).toBeCloseTo(0);
});
