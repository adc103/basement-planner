import {expect,it} from 'vitest';
import {createEmptyPlan} from '../src/core/plan';
import {MeasurementEdit,measurementPath} from '../src/core/measurement';
import {readingTitle,saveSpans} from '../src/ui/room-assistant';
import {framingHint,geometryHint} from '../src/core/photo-quality';

it('asks for space on the clipped side, and accepts the reframed subject',()=>{
  const subject='print',kind='face';
  expect(framingHint({subject,kind,points:[[.32,.5],[.58,.49],[.6,.99],[.31,.99]]})).toMatch(/bottom/);
  expect(framingHint({subject,kind,points:[[.01,.3],[.7,.3],[.7,.7],[.01,.7]]})).toMatch(/left/);
  expect(framingHint({subject,kind,points:[[.13,.3],[.7,.3],[.7,.7],[.13,.7]]})).toBeUndefined();
});
it('distinguishes a noisy boundary from conflicting evidence',()=>{
  expect(geometryHint(['edge disagreement'],3.2)).toBeUndefined();
  expect(geometryHint(['edge disagreement','opposite edges disagree'],3.2)).toBeUndefined();
  expect(geometryHint(['rim inconsistent','edge disagreement','opposite edges disagree'],3.2)).toMatch(/straighter/);
  expect(geometryHint(['unconfirmed depth'],0)).toMatch(/hold still/i);
});
it('saves editable estimates as tape lines only once and includes height',()=>{
  const plan=createEmptyPlan();
  const reading=new MeasurementEdit(measurementPath([
    {x:0,y:0,z:30},{x:45,y:0,z:30},{x:45,y:23,z:30},{x:0,y:23,z:30}
  ],true,'fitted',0)!).context();
  expect(readingTitle(reading)).toEqual('45″ × 23″ × 30″');
  saveSpans(plan,reading);
  saveSpans(plan,reading);
  expect(plan.measures).toHaveLength(5);
  expect(plan.measures.every(line=>line.truth===null)).toBe(true);
});
