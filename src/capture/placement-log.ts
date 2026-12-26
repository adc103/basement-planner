import {roomOffsetIn} from '../core/placement-depth.js';
import {Vector3,type Matrix4} from '@iwsdk/core';
import type {PlanTransform} from '../core/alignment.js';
import type {Measurement} from '../core/measurement.js';
import {INCH_M} from '../core/units.js';
import {planMatrix,type ShotPin} from './shot-pin.js';

// Where a measurement's lines really are, kept with the photo they came from
// so the capture export can be laid beside what the model was working with.

export type Placement={
  at:string;
  /** draft and shown: first drawn. moved: the lines shifted half an inch. still: a later look. */
  why:'draft'|'shown'|'recalled'|'moved'|'still';
  subject?:string;
  /** The points as measured, in plan inches [x, y, height]. */
  planIn:number[][];edges:[number,number][];
  /** The same points in tracking-space metres as the photo saw them, and where they are drawn now. */
  atShotM:number[][];drawnM:number[][];
  /** The furthest any drawn point sits from where the photo saw it, inches. */
  offIn:number;
  /** Maximum corner separation from the current plan anchor, independent of resets. */
  roomOffsetIn?:number;
  /** Same-frame physical hit in the same space as drawnM. May hit a different object. */
  pointerM?:number[];
  planAtShot:PlanTransform;planNow:PlanTransform;
  anchor:ShotPin|'not tracked'|'none';
  /** Each eye's pose when noted, to line a headset screenshot up with the drawing. */
  eyes?:{eye:string;matrix:number[];projection:number[]}[];
};
const round=(v:ArrayLike<number>)=>Array.from(v,n=>Math.round(n*1e4)/1e4);

export function placement(why:Placement['why'],shape:Measurement,captured:PlanTransform,current:PlanTransform,
  drawnBy:Matrix4,anchor:Placement['anchor'],views?:readonly XRView[]):Placement{
  const room=planMatrix(captured);
  // drawnBy is the matrix the lines' parent has in the world.
  const local=shape.points.map(p=>new Vector3(p.x,p.z,p.y).multiplyScalar(INCH_M));
  const seen=local.map(p=>p.clone().applyMatrix4(room)),drawn=local.map(p=>p.clone().applyMatrix4(drawnBy));
  const planIn=shape.points.map(p=>[p.x,p.y,p.z]),drawnM=drawn.map(p=>p.toArray());
  return {at:new Date().toISOString(),why,subject:shape.subject,
    planIn:planIn.map(round),edges:shape.edges.map(([a,b])=>[a,b]),
    atShotM:seen.map(p=>round(p.toArray())),drawnM:drawnM.map(round),
    roomOffsetIn:roomOffsetIn(planIn,drawnM,current),
    offIn:Math.round(Math.max(0,...seen.map((p,i)=>p.distanceTo(drawn[i]!)))/INCH_M*10)/10,
    planAtShot:{...captured},planNow:{...current},anchor:typeof anchor==='string'?anchor:{...anchor},
    eyes:views?.map(v=>({eye:v.eye,matrix:round(v.transform.matrix),projection:round(v.projectionMatrix)}))};
}

/** The first placement and the newest ones. */
export function keepPlacement(list:Placement[],next:Placement){
  list.push(next);
  if(list.length>40)list.splice(1,1);
}
