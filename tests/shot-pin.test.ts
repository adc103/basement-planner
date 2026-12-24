import {afterEach,expect,it,vi} from 'vitest';
import {Matrix4,Vector3} from '@iwsdk/core';
import {notePin,pinCorrection,pinDrift,pinShot,planMatrix} from '../src/capture/shot-pin.js';
import {planToWorld} from '../src/core/alignment.js';
import {keepPlacement,placement} from '../src/capture/placement-log.js';

afterEach(()=>vi.unstubAllGlobals());
const settle=()=>new Promise(resolve=>setTimeout(resolve));
function headset(){
  vi.stubGlobal('XRRigidTransform',class{constructor(readonly position:unknown,readonly orientation:unknown){}});
  const live={matrix:new Matrix4(),made:undefined as undefined|{position:{x:number;y:number;z:number}}};
  const frame={
    createAnchor:async(pose:{position:{x:number;y:number;z:number}})=>{
      live.made=pose;
      live.matrix.makeTranslation(pose.position.x,pose.position.y,pose.position.z);
      return {anchorSpace:{},delete(){}};
    },
    getPose:()=>({transform:{matrix:Array.from(live.matrix.elements)}}),
  } as unknown as XRFrame;
  return {live,frame,ref:{} as XRReferenceSpace};
}
const viewer=new Matrix4().makeTranslation(1,1.5,2).elements;

it('anchors ahead of the camera and follows where that spot goes',async()=>{
  const {live,frame,ref}=headset();
  const pin=pinShot(frame,ref,viewer)!;
  expect(live.made!.position).toEqual({x:1,y:1.5,z:.5});
  expect(pinDrift(pin,frame,ref)).toBeUndefined();
  await settle();
  expect(new Vector3(1,1,.5).applyMatrix4(pinDrift(pin,frame,ref)!)).toEqual(new Vector3(1,1,.5));
  // The headset's map shifts 10 cm.
  live.matrix.setPosition(1.1,1.5,.5);
  const moved=new Vector3(1,1,.5).applyMatrix4(pinDrift(pin,frame,ref)!);
  expect(moved.x).toBeCloseTo(1.1);
  const plan={theta:.3,tx:2,tz:-1};
  notePin(pin,plan,plan);
  expect(pin).toEqual({movedIn:3.9,turnedDeg:0,fixedIn:3.9});
});

it('keeps a drawing on its real place when only the plan anchor moves',()=>{
  const captured={theta:.4,tx:1,tz:2},current={theta:.45,tx:1.2,tz:1.9};
  const point={x:30,y:70};
  const world=planToWorld(captured,point);
  const local=planToWorld({theta:0,tx:0,tz:0},point);
  const shown=new Vector3(local.x,.5,local.z)
    .applyMatrix4(pinCorrection(captured,current,new Matrix4(),new Matrix4()))
    .applyMatrix4(planMatrix(current));
  expect(shown.x).toBeCloseTo(world.x);
  expect(shown.y).toBeCloseTo(.5);
  expect(shown.z).toBeCloseTo(world.z);
});

it('does nothing where anchors are not available',()=>{
  expect(pinShot({} as XRFrame,{} as XRReferenceSpace,viewer)).toBeUndefined();
});

it('records where the lines are against where the photo saw them',()=>{
  const captured={theta:.4,tx:1,tz:2},moved={theta:.4,tx:1.0254,tz:2};
  const shape={subject:'table',points:[{x:30,y:70,z:29},{x:90,y:70,z:29}],edges:[[0,1] as [number,number]],evidence:[]};
  const entry=placement('shown',shape,captured,moved,planMatrix(moved),'none');
  expect(entry.offIn).toBeCloseTo(1,1);
  expect(entry.planIn[1]).toEqual([90,70,29]);
  expect(entry.drawnM[0]![0]!-entry.atShotM[0]![0]!).toBeCloseTo(.0254,4);
  const list:typeof entry[]=[];
  for(let i=0;i<45;i++)keepPlacement(list,{...entry,offIn:i});
  expect([list.length,list[0]!.offIn,list[39]!.offIn]).toEqual([40,0,44]);
});
