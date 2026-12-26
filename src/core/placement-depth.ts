import type {PlanTransform} from './alignment.js';
import {INCH_M} from './units.js';

/** Compare the draw to the current room transform. Raw tracking coordinates
 * before and after a reference-space reset are not directly comparable. */
export function roomOffsetIn(planIn:number[][],drawnM:number[][],current:PlanTransform){
  const c=Math.cos(current.theta),s=Math.sin(current.theta);
  let maximum=0;
  for(let i=0;i<planIn.length;i++){
    const [x,y,z]=planIn[i],p=drawnM[i];
    maximum=Math.max(maximum,Math.hypot(
      (p[0]-current.tx)/INCH_M-(c*x-s*y),p[1]/INCH_M-z,
      (p[2]-current.tz)/INCH_M-(s*x+c*y)));
  }
  return Math.round(maximum*100)/100;
}
