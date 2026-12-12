import { expect, it } from 'vitest';
import { Object3D } from '@iwsdk/core';
import { PanelScreenBounds } from '../src/ui/panel-screen-bounds';
import { inspectorLockable } from '../src/inspector';
import { createEmptyPlan, HiddenRegionSchema, RoomSchema } from '../src/core/plan';

it('clips room labels behind the projected panel, preserving foreground and side labels', () => {
  const head = new Object3D(), panel = new Object3D(), label = new Object3D();
  panel.position.set(0,0,-0.7);
  label.scale.set(.12,.05,1);
  label.position.set(0,0,-2);
  const projection = new PanelScreenBounds();
  projection.start(head);
  const area = { left: 0, right: 0, bottom: 0, top: 0, near: 0 };
  expect(projection.panel(panel, .5, .35, area)).toBe(true);
  expect(projection.hides(label, area)).toBe(true);
  label.position.set(0,0,-.5);
  expect(projection.hides(label, area)).toBe(false);
  label.position.set(2,0,-2);
  expect(projection.hides(label, area)).toBe(false);
});

it('reads locks from the active selection kind even when IDs match', () => {
  const plan = createEmptyPlan();
  plan.rooms.push(RoomSchema.parse({id:'key',name:'Office',seed:{x:0,y:0},locked:true}));
  plan.hiddenRegions.push(HiddenRegionSchema.parse({id:'key',label:'Area',x:0,y:0,z:0,width:36,depth:24,height:24}));
  expect(inspectorLockable(plan,'room','key')?.locked).toBe(true);
  expect(inspectorLockable(plan,'hidden-region','key')?.locked).toBe(false);
});
