import {Matrix4,Vector3} from '@iwsdk/core';
import {createAnchorAt} from '../app/xr-anchor.js';
import {debugLog} from '../app/debug-report.js';
import type {PlanTransform} from '../core/alignment.js';
import {INCH_M} from '../core/units.js';

// A measurement belongs to the real place it was photographed, not to the floor
// plan. Each shot gets its own anchor near the subject (Meta advises within 3 m),
// and whatever that anchor has moved since the shutter moves the drawing too.

/** How it went, kept on the frame so the capture export shows it. */
export type ShotPin={
  /** How far the headset has moved this spot since the shutter. */
  movedIn:number;turnedDeg:number;
  /** How far off the drawing would be if it followed the plan's anchor instead. */
  fixedIn:number;
};
type State={at:Vector3;drift:Matrix4;tracked:boolean;anchor?:XRAnchor};
const states=new WeakMap<ShotPin,State>();
const anchors:XRAnchor[]=[];
const KEEP=12;
const AHEAD_M=1.5;

/** Call inside the shutter's XR frame. viewer is its 4×4 pose in the tracking space. */
export function pinShot(frame:XRFrame,ref:XRReferenceSpace,viewer:ArrayLike<number>):ShotPin|undefined{
  const at=new Vector3(viewer[12]!-viewer[8]!*AHEAD_M,viewer[13]!-viewer[9]!*AHEAD_M,viewer[14]!-viewer[10]!*AHEAD_M);
  let made:Promise<XRAnchor>|null=null;
  try{made=createAnchorAt(frame,ref,{position:{x:at.x,y:at.y,z:at.z},orientation:{x:0,y:0,z:0,w:1}});}
  catch{ /* e.g. an inactive frame: same as no anchors. */ }
  if(!made)return;
  const pin:ShotPin={movedIn:0,turnedDeg:0,fixedIn:0};
  const state:State={at,drift:new Matrix4(),tracked:false};
  states.set(pin,state);
  made.then(anchor=>{
    state.anchor=anchor;
    anchors.push(anchor);
    while(anchors.length>KEEP)try{anchors.shift()!.delete();}catch{ /* session over */ }
  },()=>{debugLog.live.shotPin='anchor failed';});
  return pin;
}

/** The room plan's place in the tracking space, as a matrix. */
export function planMatrix(t:PlanTransform,out=new Matrix4()){
  return out.makeRotationY(-t.theta).setPosition(t.tx,0,t.tz);
}

/**
 * For geometry parented to the plan group: plan now⁻¹ × movement since the
 * shutter × plan at the shutter.
 */
export function pinCorrection(captured:PlanTransform,current:PlanTransform,drift:Matrix4,out:Matrix4){
  return planMatrix(current,out).invert().multiply(drift).multiply(planMatrix(captured,then));
}

const then=new Matrix4();
const now=new Matrix4(),start=new Matrix4(),a=new Vector3(),b=new Vector3();

/**
 * Updates and returns the movement since the shutter: it takes a point as the
 * shot saw it to where that real place is now. Undefined until first tracked.
 */
export function pinDrift(pin:ShotPin,frame:XRFrame|undefined,ref:XRReferenceSpace|null|undefined):Matrix4|undefined{
  const s=states.get(pin);
  if(!s)return;
  if(s.anchor&&frame&&ref)try{
    const pose=frame.getPose(s.anchor.anchorSpace,ref);
    if(pose){
      now.fromArray(pose.transform.matrix);
      s.drift.multiplyMatrices(now,start.makeTranslation(-s.at.x,-s.at.y,-s.at.z));
      s.tracked=true;
    }
  }catch{ /* deleted or from an ended session: keep the last known place */ }
  return s.tracked?s.drift:undefined;
}

export function pinTracked(pin:ShotPin){return !!states.get(pin)?.tracked;}

/** The movement already known, without asking the headset. */
export function lastDrift(pin:ShotPin){const s=states.get(pin);return s?.tracked?s.drift:undefined;}

export function notePin(pin:ShotPin,captured:PlanTransform,current:PlanTransform){
  const s=states.get(pin);
  if(!s?.tracked)return;
  a.copy(s.at).applyMatrix4(s.drift);
  const movedIn=Math.round(a.distanceTo(s.at)/INCH_M*10)/10;
  b.copy(s.at).applyMatrix4(planMatrix(captured,now).invert()).applyMatrix4(planMatrix(current,start));
  const fixedIn=Math.round(a.distanceTo(b)/INCH_M*10)/10;
  const m=s.drift.elements;
  const turnedDeg=Math.round(Math.acos(Math.max(-1,Math.min(1,(m[0]!+m[5]!+m[10]!-1)/2)))*1800/Math.PI)/10;
  if(Math.abs(movedIn-pin.movedIn)<.2&&Math.abs(fixedIn-pin.fixedIn)<.2&&Math.abs(turnedDeg-pin.turnedDeg)<.2)return;
  pin.movedIn=movedIn;pin.fixedIn=fixedIn;pin.turnedDeg=turnedDeg;
  debugLog.live.shotPin=`spot moved ${movedIn} in, turned ${turnedDeg} deg; differs from the plan anchor by ${fixedIn} in`;
}
