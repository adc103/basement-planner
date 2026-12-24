import {afterEach,expect,it,vi} from 'vitest';
import {Matrix4,Object3D} from '@iwsdk/core';
import {pinShot} from '../src/capture/shot-pin.js';
import {measurementPath} from '../src/core/measurement.js';
import type {Frame} from '../src/core/photo-measure.js';

const transform={theta:0,tx:0,tz:0};
vi.mock('../src/app/context.js',()=>({appContext:()=>({transform})}));
vi.mock('../src/ui/dimension-hud.js',async()=>{
  const {Group}=await import('@iwsdk/core');
  return {DimensionHUD:class{root=new Group();capacity=5;show(){}setOpacity(){}clearFrom(){}updateScale(){}dispose(){}}};
});
afterEach(()=>vi.unstubAllGlobals());

it('moves the drawn lines with the shot anchor and records where they went',async()=>{
  vi.stubGlobal('XRRigidTransform',class{constructor(readonly position:unknown,readonly orientation:unknown){}});
  vi.stubGlobal('matchMedia',()=>({matches:true}));
  const anchor=new Matrix4().makeTranslation(0,0,-1.5);
  const xr={createAnchor:async()=>({anchorSpace:{},delete(){}}),
    getPose:()=>({transform:{matrix:anchor.elements}}),getViewerPose:()=>({views:[]})} as unknown as XRFrame;
  const ref={} as XRReferenceSpace;
  const frame={transform:{...transform},pin:pinShot(xr,ref,new Matrix4().elements)} as Frame;
  await new Promise(resolve=>setTimeout(resolve));
  const {MeasurementPreview}=await import('../src/ui/measurement-preview.js');
  const preview=new MeasurementPreview();
  preview.set(measurementPath([{x:0,y:0,z:30},{x:40,y:0,z:30}]),frame,true);
  preview.update(true,false,new Object3D(),xr,ref);
  anchor.setPosition(.1,0,-1.5);
  preview.update(true,false,new Object3D(),xr,ref);
  expect(frame.placed!.map(p=>p.why)).toEqual(['draft','moved']);
  expect(frame.placed![1]!.offIn).toBeCloseTo(3.9,1);
  expect(frame.pin!.movedIn).toBeCloseTo(3.9,1);
});
