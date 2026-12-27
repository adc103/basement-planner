import type { MeasurementEdit } from '../core/measurement.js';
import type {Plan} from '../core/plan.js';
import {addMeasure} from '../core/ops.js';
import type { Draft } from 'immer';

type Reading=ReturnType<MeasurementEdit['context']>;
const inches=(n:number)=>Number(n.toFixed(1))+'″';

// Opposite sides are averaged only for a closed four-edge perimeter.
// Keep the individual labels on the outline, including after a handle edit.
export function readingTitle({edges,heightIn}:Reading){
  if(edges.length===(heightIn===undefined?4:5)&&edges.slice(0,4).every(({a,b},i)=>a===i&&b===(i+1)%4)){
    const sides=[0,1].map(i=>(edges[i].distanceIn+edges[i+2].distanceIn)/2);
    if(heightIn!==undefined)sides.push(heightIn);
    return sides.map(inches).join(' × ');
  }
  return edges.length===1?inches(edges[0].distanceIn):edges.length+' measured spans';
}

// Save estimated line segments, never set a verified tape length.
// Repeated saves and reversed endpoints must not duplicate plan measures.
export function saveSpans(plan:Draft<Plan>,reading:Reading){
  const same=(p:Reading['points'][number],q:Reading['points'][number])=>
    Math.hypot(p.x-q.x,p.y-q.y,p.z-q.z)<.01;
  for(const {a,b} of reading.edges){
    const p=reading.points[a],q=reading.points[b];
    if(!plan.measures.some(m=>same(p,m.a)&&same(q,m.b)||same(p,m.b)&&same(q,m.a)))
      addMeasure(plan,p,q);
  }
}
