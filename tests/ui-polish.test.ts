import { describe, expect, it, vi } from 'vitest';
import { Group, type UIKitMLAsset } from '@iwsdk/core';
import { WorkspaceKeyboard } from '../src/ui/workspace-keyboard';
import { feedback } from '../src/input/feedback';
import { loadSharpTextLayers, setSharpTextLayers, sharpTextLayersEnabled, SHARP_TEXT_KEY } from '../src/app/panel-layer-preference';

describe('compositor preference',()=>{
  it('defaults on, persists changes and tolerates unavailable storage',()=>{
    const values=new Map<string,string>();
    const storage={getItem:(key:string)=>values.get(key)??null,setItem:(key:string,value:string)=>{values.set(key,value);}};
    expect(loadSharpTextLayers(storage)).toBe(true);
    setSharpTextLayers(true,storage);
    expect(values.get(SHARP_TEXT_KEY)).toBe('true');
    expect(loadSharpTextLayers(storage)).toBe(true);
    setSharpTextLayers(false,storage);
    expect(sharpTextLayersEnabled()).toBe(false);
    expect(loadSharpTextLayers(storage)).toBe(false);
    expect(loadSharpTextLayers({getItem(){throw Error('storage unavailable');}})).toBe(true);
  });
});

it('emits one tactile tick for each virtual key and a detent for editing and action keys',()=>{
  const elements=new Map<string,{name:string;setProperties:ReturnType<typeof vi.fn>;addEventListener:(kind:string,fn:()=>void)=>void;removeEventListener:(kind:string,fn:()=>void)=>void;click?:()=>void}>();
  const doc={getElementById(id:string){
    let el=elements.get(id);
    if(!el){el={name:id,setProperties:vi.fn(),addEventListener(_kind,fn){this.click=fn;},removeEventListener(_kind,fn){if(this.click===fn)this.click=undefined;}};elements.set(id,el);}
    return el;
  }} as unknown as UIKitMLAsset;
  const win={addEventListener:vi.fn(),removeEventListener:vi.fn()} as unknown as Window;
  const emit=vi.spyOn(feedback,'emit').mockImplementation(()=>{}),unlock=vi.spyOn(feedback,'unlock').mockImplementation(()=>{});
  const send=vi.fn();
  const keyboard=new WorkspaceKeyboard(undefined,doc,new Group(),vi.fn(),send,win);
  try{
    keyboard.open('');keyboard.focus('');
    const click=(id:string)=>elements.get('key-'+id)?.click?.();
    click('shift');click('q');click('space');click('period');click('backspace');click('clear');
    expect(emit.mock.calls.map(c=>c[0])).toEqual(['detent','hover','hover','hover','detent','detent']);
    click('done');expect(keyboard.isVisible).toBe(false);
    click('q');expect(emit).toHaveBeenCalledTimes(7);
    keyboard.focus('draft');click('send');expect(send).toHaveBeenCalledOnce();
    expect(emit.mock.calls.at(-1)?.[0]).toBe('detent');
  }finally{keyboard.dispose();emit.mockRestore();unlock.mockRestore();}
  expect(elements.get('key-q')?.click).toBeUndefined();
});

import { Vector3 } from '@iwsdk/core';
import { PanelGripPose } from '../src/input/manipulation-system';

it('keeps a grabbed panel upright and retains bounded depth across SDK translation and release',()=>{
  const panel=new Group(),head=new Vector3(0,1.6,0),grip=new PanelGripPose();
  panel.position.set(0,1.6,-1);panel.rotation.set(.8,.1,.4);
  for(let i=0;i<10;i++){
    // Simulate an SDK update resetting the panel to its native pointer pose.
    panel.position.set(0,1.6,-1);
    grip.move(panel,head,-1,.1);
  }
  expect(panel.position.distanceTo(head)).toBeCloseTo(1.9);
  expect(panel.quaternion.x).toBeCloseTo(0);expect(panel.quaternion.z).toBeCloseTo(0);
  for(let i=0;i<20;i++)grip.move(panel,head,-1,.1);
  expect(panel.position.distanceTo(head)).toBeCloseTo(2.5);
  for(let i=0;i<30;i++)grip.move(panel,head,1,.1);
  expect(panel.position.distanceTo(head)).toBeCloseTo(.45);
  expect(panel.position.distanceTo(head)).toBeCloseTo(.45);
  // Simulate the SDK writing the original pose one final time at release.
  panel.position.x=.2;panel.position.z=-.6;grip.move(panel,head,0,.1);
  const heldPosition=panel.position.clone(),heldRotation=panel.quaternion.clone();
  panel.position.set(0,1.6,-1);panel.rotation.set(.8,.1,.4);grip.finish();
  expect(panel.position.distanceTo(heldPosition)).toBeLessThan(1e-8);
  expect(panel.quaternion.angleTo(heldRotation)).toBeLessThan(1e-7);
  expect(panel.position.distanceTo(head)).toBeGreaterThanOrEqual(.45-1e-7);
});


it('preserves the last world-facing pose on release even under a transformed parent',()=>{
  const parent=new Group(),panel=new Group(),head=new Vector3(0,1.6,0),grip=new PanelGripPose();
  parent.position.set(.1,.2,.3);parent.rotation.y=.4;parent.add(panel);
  panel.position.set(.5,1.1,-1.1);grip.move(panel,head,0,.016);
  const position=panel.getWorldPosition(new Vector3()),rotation=panel.getWorldQuaternion(panel.quaternion.clone());
  expect(Math.abs(rotation.y)).toBeGreaterThan(.01);
  // Final SDK write and a changed parent transform must not change the last held world pose.
  panel.position.set(0,0,0);panel.rotation.set(.7,-.6,.3);parent.rotation.y=-.4;
  grip.finish();
  expect(panel.getWorldPosition(new Vector3()).distanceTo(position)).toBeLessThan(1e-7);
  expect(panel.getWorldQuaternion(panel.quaternion.clone()).angleTo(rotation)).toBeLessThan(1e-7);
  grip.finish();expect(panel.getWorldQuaternion(panel.quaternion.clone()).angleTo(rotation)).toBeLessThan(1e-7);
});
