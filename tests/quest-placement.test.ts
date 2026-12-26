import {expect,it} from 'vitest';
import {opticalPose,readOptics} from '../src/core/quest-optics';
import {photoCamera} from '../src/core/photo-path';
import {roomOffsetIn} from '../src/core/placement-depth';
import type {Frame} from '../src/core/photo-measure';

const track={width:640,height:480,facingMode:'environment',resizeMode:'none',
  lensCalibration:[1166,1166,861,862,0],
  lensRotation:{x:-.9954,y:.0052,z:.00029,w:.095665},
  lensTranslation:{x:.032,y:-.017,z:-.065}};
const viewer=[1,0,0,0,0,1,0,0,0,0,1,0,1,2,3,1];

it('reads the track side and maps the centered crop at both supported sizes',()=>{
  const o=readOptics(track,640,480,0)!;
  expect(o.side).toBe(1);
  expect(o.projection).toEqual([2332/1728,2332/1296,1-1722/1728,1292/1296-1]);
  expect(readOptics({...track,width:1280,height:960},1280,960,1)?.projection).toEqual(o.projection);
  const pose=opticalPose(viewer,o);
  expect(pose.slice(12)).toEqual([1.032,1.983,2.935,1]);
  expect(pose[1]).toBeCloseTo(-.01041,4);
  expect(pose[6]).toBeCloseTo(-.19045,4);
  expect(pose[9]).toBeCloseTo(.19045,4);
  expect(pose[10]).toBeCloseTo(.9817,4);
});

it('rotates the camera offset with the head and preserves the original depth pose',()=>{
  const left={...track,lensTranslation:{...track.lensTranslation,x:-.032}};
  const o=readOptics(left,640,480,0)!;
  expect(o.side).toBe(-1);
  const head=[0,0,-1,0,0,1,0,0,1,0,0,0,0,0,0,1];
  const f={quest:{viewer:head,side:o.side,optics:o},projection:[...viewer],pose:viewer} as Frame;
  expect(photoCamera(f)?.pose.slice(12)).toEqual([-.065,-.017,.032,1]);
  expect(f.pose).toEqual(viewer);
  expect(f.projection).toEqual(viewer);
});

it('rejects incomplete, inconsistent or unsupported optics',()=>{
  expect(readOptics(track,640,480,-1)).toBeUndefined();
  expect(readOptics(track,1280,960,1)).toBeUndefined();
  for(const extra of [{lensRotation:null},{lensCalibration:[NaN,1,2,3]},
    {lensTranslation:{x:0,y:0,z:0}},{resizeMode:'crop-and-scale'},
    {lensRotation:{x:0,y:0,z:0,w:1}}]){
    const settings={...track,...extra};
    expect(readOptics(settings,640,480,0)).toBeUndefined();
  }
  const legacy={quest:{viewer,side:0},projection:[...viewer]} as Frame;
  expect(photoCamera(legacy)?.projection[0]).toBeCloseTo(2*868.31/1280,9);
});

it('ignores a tracking-space reset but detects actual placement errors',()=>{
  const t={theta:Math.PI/2,tx:1,tz:-2};
  const p=[[2,3,4]],d=[[1-3*.0254,4*.0254,-2+2*.0254]];
  expect(roomOffsetIn(p,d,t)).toBe(0);
  d[0][2]+=.0508;
  expect(roomOffsetIn(p,d,t)).toBe(2);
});
