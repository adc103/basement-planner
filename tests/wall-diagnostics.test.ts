import { describe, expect, it } from 'vitest';
import { project, projectSegment, cornerDifference } from '../src/lab/wall-diagnostics';
const pose=[1,0,0,0,0,1,0,0,0,0,1,0,1,2,3,1];
const projection=[2,0,0,0,0,2,0,0,0,0,-1,-1,0,0,-.2,0];
describe('wall diagnostic projection',()=>{
  const camera={eye:'left',pose,projection};
  it('projects world points using actual camera translation and top-first image coordinates',()=>{
    expect(project([1,2,1],camera,800,600)).toEqual([400,300]);
    expect(project([1.5,2.5,1],camera,800,600)).toEqual([600,150]);
    expect(project([1,2,4],camera,800,600)).toBeNull();
  });
  it('corrects for camera rotation and off-center projection',()=>{
    const v={eye:'right',pose:[0,0,-1,0,0,1,0,0,1,0,0,0,1,2,3,1],projection:[...projection]};
    v.projection[8]=.25;
    expect(project([-1,2,3],v,800,600)).toEqual([300,300]);
  });
  it('projects the visible part of a wall edge when its other endpoint is behind the camera',()=>{
    const visible=projectSegment([1,2,1],[2,2,4],camera,800,600)!;
    expect(visible[0]).toEqual([400,300]);
    expect(visible[1][0]).toBeGreaterThan(800);
    expect(visible[1][1]).toBeCloseTo(300);
    expect(projectSegment([1,2,4],[2,2,5],camera,800,600)).toBeNull();
  });
  it('does not mistake a missing measurement for a matching corner',()=>{
    const corner={point:[0,2,1]} as NonNullable<Parameters<typeof cornerDifference>[0]>;
    expect(cornerDifference(null,null)).toBe(0);
    expect(cornerDifference(corner,null)).toBeNull();
    expect(cornerDifference(corner,{...corner,point:[0,2,1.02]})).toBeCloseTo(.02);
  });
});
