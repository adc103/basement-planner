import {expect,it} from 'vitest';
import {MeasurementEdit,measurementPath} from '../src/core/measurement';
import {measureFace} from '../src/core/photo-face';
import {project,type Frame,type UV} from '../src/core/photo-measure';
import {INCH_M} from '../src/core/units';

const points=[{x:0,y:0,z:32},{x:20,y:0,z:32},{x:20,y:30,z:32},{x:0,y:30,z:32}];

it('moves both connected spans, preserves vertical height and reverses corrections',()=>{
  const edit=new MeasurementEdit(measurementPath(points,true,'fitted',7,1)!);
  const original=edit.context();
  expect(edit.move(1,{x:22,y:1,z:34})).toBe(true);
  expect(edit.context().heightIn).toBe(27);
  expect(edit.context().edges[4].horizontalIn).toBe(0);
  expect(edit.context().edges[0].distanceIn).toBeGreaterThan(22);
  expect(edit.context().edges[1].distanceIn).toBeLessThan(30);
  expect(edit.move(4,{x:7,y:8,z:38})).toBe(false);
  expect(edit.move(4,{x:7,y:8,z:12})).toBe(true);
  expect(edit.context().heightIn).toBe(22);
  expect(edit.context().edges[4].horizontalIn).toBe(0);
  edit.undo();edit.undo();
  expect(edit.context()).toEqual(original);
  expect(edit.changed).toBe(false);
});
it('does not draw through missing points or rejected spans',()=>{
  expect(measurementPath([points[0],null,points[2]])).toBeUndefined();
  expect(measurementPath(points,false,'depth',undefined,0,[true,false,true])!.edges).toEqual([[0,1],[2,3]]);
  expect(measurementPath([...points,null,...points])!.edges).toHaveLength(6);
});
function panel(slope:number):Frame{
  const w=160;
  const f:Frame={width:w,height:w,mm:new Uint16Array(w*w),projection:[2,0,0,0,0,2,0,0,0,0,-1,-1,0,0,-.2,0],
    pose:[1,0,0,0,0,1,0,0,0,0,1,0,0,1,0,1],transform:{theta:0,tx:0,tz:0},registered:true,time:0,epoch:1};
  for(let i=0;i<w*w;i++)f.mm[i]=Math.round(2000/(1-slope*((i%w+.5)/w-.5)));
  return f;
}
const outline:UV[]=[[.25,.25],[.75,.25],[.75,.75],[.25,.75]];
it('recovers vertical and tilted faces with foreground outliers',()=>{
  for(const slope of [0,.6]){
    const f=panel(slope);
    for(let i=0;i<f.mm.length;i+=9)f.mm[i]=800;
    const face=measureFace(f,outline,'photo');
    expect(face.sideSpansIn[1]).toBeCloseTo(1/(1-.25*slope)/INCH_M,0);
    for(let i=0;i<4;i++)expect(project(f,face.points[i])![0]).toBeCloseTo(outline[i][0],3);
    expect(face.supportFraction).toBeGreaterThan(.85);
  }
});
it('rejects unrelated surfaces, no depth and missing registration',()=>{
  const f=panel(0);
  f.mm.fill(1000,0,f.mm.length/2);
  expect(()=>measureFace(f,outline,'photo')).toThrow();
  f.mm.fill(0);
  expect(()=>measureFace(f,outline,'photo')).toThrow();
  f.registered=false;
  expect(()=>measureFace(f,outline,'photo')).toThrow();
});
