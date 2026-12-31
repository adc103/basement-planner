import { describe, expect, it } from 'vitest';
import { luma, onCeiling, questCameraView, rgbJunction, VisualCornerTrack } from '../src/lab/rgb-junction';
import { project } from '../src/lab/wall-diagnostics';
const head=[1,0,0,0,0,1,0,0,0,0,1,0,0,1.6,0,1];
const settings={lensCalibration:[1166,1166,864,864,0],lensRotation:{x:1,y:0,z:0,w:0},lensTranslation:{x:.03,y:0,z:-.065}};
describe('RGB ceiling junction',()=>{
  it('converts native square sensor intrinsics into the 4:3 camera crop and respects the lens offset',()=>{
    const view=questCameraView(settings,head,1280,960)!;
    expect(view.pose[12]).toBeCloseTo(.03);
    expect(view.pose[14]).toBeCloseTo(-.065);
    expect(project([.03,1.6,-2],view,1280,960)).toEqual([640,480]);
    const corner:[number,number,number]=[.5,2.4,-2.5],pixel=project(corner,view,1280,960)!;
    const p=onCeiling(view,1280,960,...pixel,2.4)!;
    expect(Math.hypot(...p.map((v,i)=>v-corner[i]))).toBeLessThan(1e-6);
    expect(questCameraView({},head,1280,960)).toBeNull();
    expect(questCameraView(settings,head,1280,1280)).toBeNull();
  });
  it('localizes a visible three-surface junction even when the pointer is offset',()=>{
    const view=questCameraView(settings,head,1280,960)!;
    const w=640,h=480,corner:[number,number,number]=[.03,2.4,-2.5],pixel=project(corner,view,w,h)!;
    const rgba=new Uint8ClampedArray(w*h*4);
    for(let y=0;y<h;y++)for(let x=0;x<w;x++){
      const dx=x-pixel[0],dy=y-pixel[1];
      const value=dy<-Math.abs(dx)*.40?165:dx<0?125:85;
      rgba.set([value,value,value,255],(y*w+x)*4);
    }
    const result=rgbJunction(luma(rgba,w,h),view,[.18,2.4,-2.45])!;
    expect(result).not.toBeNull();
    expect(Math.hypot(result.pixel[0]-pixel[0],result.pixel[1]-pixel[1])).toBeLessThan(6);
    expect(Math.hypot(...result.point.map((v,i)=>v-corner[i]))).toBeLessThan(.06);
    rgba.fill(128);
    expect(rgbJunction(luma(rgba,w,h),view,corner)).toBeNull();
  });
  it('finds a ceiling V even if both wall faces have identical RGB values',()=>{
    const view=questCameraView(settings,head,1280,960)!;
    const w=640,h=480,corner:[number,number,number]=[.03,2.4,-2.5],pixel=project(corner,view,w,h)!;
    const rgba=new Uint8ClampedArray(w*h*4);
    for(let y=0;y<h;y++)for(let x=0;x<w;x++){
      const dx=x-pixel[0],dy=y-pixel[1];
      const value=dy<-Math.abs(dx)*.40?135:110;
      rgba.set([value,value,value,255],(y*w+x)*4);
    }
    const result=rgbJunction(luma(rgba,w,h),view,[.10,2.4,-2.5])!;
    expect(result).not.toBeNull();
    expect(Math.hypot(result.pixel[0]-pixel[0],result.pixel[1]-pixel[1])).toBeLessThan(6);
    // A straight ceiling boundary has no junction.
    for(let y=0;y<h;y++)for(let x=0;x<w;x++){
      const value=y<pixel[1]?135:110;
      rgba.set([value,value,value,255],(y*w+x)*4);
    }
    expect(rgbJunction(luma(rgba,w,h),view,corner)).toBeNull();
  });
  it('requires corroborating shutters and keeps the last measured corner through loss of camera coverage',()=>{
    const track=new VisualCornerTrack();
    expect(track.add(0,[1,2.4,2])).toBeNull();
    expect(track.add(150,[1.02,2.4,1.98])).toBeNull();
    expect(track.add(300,[.98,2.4,2.01])).toMatchObject({point:[1,2.4,2],normals:null,source:'rgb'});
    expect(track.add(450,[1.8,2.4,1.7])).toBeNull();
    // A corner near the top of the camera image can disappear for seconds,
    // even as the controller keeps pointing at that physical junction.
    expect(track.get([1.05,2.4,2.08])).toMatchObject({point:[1,2.4,2],observedAt:300});
    expect(track.get([1.8,2.4,1.7])).toBeNull();
    expect(track.add(7500,[1.02,2.4,2.01])?.point).toEqual([1,2.4,2]);
    // Only a corroborated new corner can replace the last one.
    expect(track.add(8000,[3,2.4,2])).toBeNull();
    expect(track.add(8150,[3,2.4,2])).toBeNull();
    expect(track.add(8300,[3,2.4,2])?.point).toEqual([3,2.4,2]);
    expect(track.get([1,2.4,2])).toBeNull();
    track.reset();expect(track.get([3,2.4,2])).toBeNull();
  });
});
