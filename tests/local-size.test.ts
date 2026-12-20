import {expect,it} from 'vitest';
import {localSize,sizeAtHit} from '../src/core/local-size';
import {INCH_M} from '../src/core/units';
import {probe,type Frame,type UV} from '../src/core/photo-measure';
import {MeasurementEdit} from '../src/core/measurement';

function scene(kind='box'){
  const w=200;
  const f:Frame={width:w,height:w,mm:new Uint16Array(w*w),registered:false,epoch:1,time:0,
    transform:{theta:0,tx:0,tz:0},pose:[1,0,0,0,0,0,-1,0,0,1,0,0,0,60*INCH_M,0,1],
    projection:[2,0,0,0,0,2,0,0,0,0,-1,-1,0,0,-.1,0]};
  const c=Math.cos(.43),s=Math.sin(.43);
  for(let i=0;i<w*w;i++){
    const x=((i%w+.5)/w-.5)*40,y=((Math.floor(i/w)+.5)/w-.5)*40;
    const a=x*c+y*s,b=y*c-x*s;
    const inside=kind==='round'?x*x+y*y<100:kind==='crop'?Math.abs(y)<8:Math.abs(a)<12&&Math.abs(b)<8;
    f.mm[i]=Math.round((inside?40:kind==='missing'?0:55)*INCH_M*1000);
  }
  return f;
}
const center:UV=[.5,.5];
it('fits a rotated face from a single hit and measures to local support above virtual zero',()=>{
  const f=scene(),shape=sizeAtHit(f,probe(f,center).point);
  const m=new MeasurementEdit(shape).context();
  expect(m.bounds).toBe(true);
  expect(m.edges[0].distanceIn).toBeCloseTo(24,0);
  expect(m.edges[1].distanceIn).toBeCloseTo(16,0);
  expect(m.heightIn).toBeCloseTo(15,0);
});
it('bounds a round surface without requiring four straight sides',()=>{
  const {width,depth}=localSize(scene('round'),center);
  expect(width).toBeCloseTo(20,0);
  expect(depth).toBeCloseTo(20,0);
});
it('measures a vertical panel without inventing its thickness or a floor',()=>{
  const f=scene();
  f.pose=[1,0,0,0,0,1,0,0,0,0,1,0,0,1,0,1];
  const m=sizeAtHit(f,probe(f,center).point);
  expect(m.height).toBeUndefined();
  expect(m.edges).toHaveLength(4);
});
it('rejects a cropped face, missing background, bad hit and zero depth',()=>{
  expect(()=>localSize(scene('crop'),center)).toThrow(/outside/);
  expect(()=>localSize(scene('missing'),center)).toThrow(/edge/);
  const f=scene();
  expect(()=>sizeAtHit(f,{x:0,y:0,z:9})).toThrow(/disagree/);
  f.mm.fill(0);
  expect(()=>localSize(f,center)).toThrow();
});
