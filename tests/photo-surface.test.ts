import {expect,it} from 'vitest';
import {measureSurface} from '../src/core/photo-surface';
import {INCH_M} from '../src/core/units';
import {project,type Frame,type UV} from '../src/core/photo-measure';

// Looking straight down on a round item. A 16-inch diameter top sits
// 15 inches above a support whose elevation can change between scenes.
function scene(base:number){
  const w=240,z=base+15;
  const f:Frame={width:w,height:w,mm:new Uint16Array(w*w),registered:true,epoch:1,time:0,
    transform:{theta:0,tx:0,tz:0},pose:[1,0,0,0,0,0,-1,0,0,1,0,0,0,(z+24)*INCH_M,0,1],
    projection:[2,0,0,0,0,2,0,0,0,0,-1,-1,0,0,-.1,0]};
  for(let i=0;i<w*w;i++){
    const r=Math.hypot(i%w+.5-w/2,Math.floor(i/w)+.5-w/2);
    f.mm[i]=Math.round((r<80?24:39)*INCH_M*1000);
  }
  const outline:UV[]=Array.from({length:8},(_,i)=>project(f,{x:8*Math.cos(i*Math.PI/4),y:8*Math.sin(i*Math.PI/4),z})!);
  return {f,outline};
}

it('uses the local support for height, including on raised shelves and below virtual zero',()=>{
  for(const base of [-2,0,25]){
    const {f,outline}=scene(base);
    const result=measureSurface(f,outline,'photo',[.856,.5]);
    expect(result.topElevationIn).toBe(base+15);
    expect(result.supportElevationIn).toBe(base);
    expect(result.objectHeightIn).toBe(15);
    expect(result.sideSpansIn).toEqual(Array(8).fill(6.1));
  }
});

it('keeps side lengths but withholds height for absent, distant, same-level or missing support',()=>{
  const {f,outline}=scene(15);
  for(const support of [undefined,[.98,.5],[.5,.5]] as (UV|undefined)[]){
    expect(measureSurface(f,outline,'photo',support).objectHeightIn).toBeNull();
  }
  for(let i=0;i<f.mm.length;i++)if(i%240>200)f.mm[i]=0;
  expect(measureSurface(f,outline,'photo',[.856,.5]).objectHeightIn).toBeNull();
  f.mm.fill(0);
  expect(()=>measureSurface(f,outline,'photo')).toThrow();
});

it('rejects sloped interiors and unavailable RGB registration',()=>{
  const {f,outline}=scene(0);
  f.registered=false;
  expect(()=>measureSurface(f,outline,'photo')).toThrow();
  for(let i=0;i<f.mm.length;i++)f.mm[i]+=i%240;
  expect(()=>measureSurface(f,outline,'depth-guide')).toThrow();
});

it('rejects crossed perimeters instead of projecting across the background',()=>{
  const {f,outline:o}=scene(15);
  expect(()=>measureSurface(f,[o[0],o[4],o[2],o[6]],'photo')).toThrow(/crossing/);
});
