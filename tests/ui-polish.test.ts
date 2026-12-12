import { describe, expect, it, vi } from 'vitest';
import { Group, type UIKitMLAsset } from '@iwsdk/core';
import { bindTypingKey } from '../src/ui/typing-key';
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

it('commits keyboard characters once on pointerdown even when release drifts to another key',()=>{
  const elements=new Map<string,{name:string;setProperties:ReturnType<typeof vi.fn>;handlers:Map<string,(e:{button?:number})=>void>;addEventListener:(kind:string,fn:(e:{button?:number})=>void)=>void;removeEventListener:(kind:string,fn:(e:{button?:number})=>void)=>void}>();
  const doc={getElementById(id:string){
    let el=elements.get(id);
    if(!el){el={name:id,setProperties:vi.fn(),handlers:new Map(),addEventListener(kind,fn){this.handlers.set(kind,fn);},removeEventListener(kind,fn){if(this.handlers.get(kind)===fn)this.handlers.delete(kind);}};elements.set(id,el);}
    return el;
  }} as unknown as UIKitMLAsset;
  const win={addEventListener:vi.fn(),removeEventListener:vi.fn()} as unknown as Window;
  const emit=vi.spyOn(feedback,'emit').mockImplementation(()=>{}),unlock=vi.spyOn(feedback,'unlock').mockImplementation(()=>{});
  const send=vi.fn(),keyboard=new WorkspaceKeyboard(undefined,doc,new Group(),vi.fn(),send,win);
  const fire=(id:string,event:string,button=0)=>elements.get('key-'+id)?.handlers.get(event)?.({button});
  try{
    keyboard.open('');keyboard.focus('');
    fire('shift','pointerdown');fire('q','pointerdown');fire('w','pointerup');fire('q','click');
    expect(keyboard.editor.text).toBe('Q');
    fire('space','pointerdown');fire('period','pointerdown');fire('backspace','pointerdown');
    fire('w','pointerdown',2);expect(keyboard.editor.text).toBe('Q ');
    expect(emit.mock.calls.map(c=>c[0])).toEqual(['tap','tap','tap','tap','tap']);
    fire('clear','pointerdown');expect(keyboard.editor.text).toBe('Q ');
    fire('clear','click');expect(keyboard.editor.text).toBe('');
    fire('done','pointerdown');expect(keyboard.isVisible).toBe(true);fire('done','click');expect(keyboard.isVisible).toBe(false);
    fire('q','pointerdown');expect(keyboard.editor.text).toBe('');
    keyboard.focus('draft');fire('send','pointerdown');expect(send).not.toHaveBeenCalled();fire('send','click');expect(send).toHaveBeenCalledOnce();
  }finally{keyboard.dispose();emit.mockRestore();unlock.mockRestore();}
  expect(elements.get('key-q')?.handlers.size).toBe(0);
});

it('shares primary-down semantics with dimension keypad and removes the listener',()=>{
  const handlers=new Map<string,(e:{button:number})=>void>(),element={addEventListener:(k:string,fn:(e:{button:number})=>void)=>handlers.set(k,fn),removeEventListener:(k:string)=>handlers.delete(k)};
  let value='',enabled=true;
  const emit=vi.spyOn(feedback,'emit').mockImplementation(()=>{}),unlock=vi.spyOn(feedback,'unlock').mockImplementation(()=>{});
  const cleanup=bindTypingKey(element as never,()=>enabled,()=>value+='7');
  try{handlers.get('pointerdown')?.({button:0});handlers.get('pointerup')?.({button:0});handlers.get('click')?.({button:0});
    handlers.get('pointerdown')?.({button:2});enabled=false;handlers.get('pointerdown')?.({button:0});
    expect(value).toBe('7');expect(emit).toHaveBeenCalledExactlyOnceWith('tap');
  }finally{cleanup();emit.mockRestore();unlock.mockRestore();}
  expect(handlers.size).toBe(0);
});

import { Euler, Vector3 } from '@iwsdk/core';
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

it.each([1, -1])('clamps grab pitch and keeps zero roll on release (head side %s)', sign => {
  const panel = new Group();
  panel.position.set(.2, 1.6, -.7);
  const head = new Vector3(0, 1.6 + sign * 2, 0);
  const grip = new PanelGripPose();
  grip.move(panel, head, 0, .016);
  const held = panel.quaternion.clone();
  const angles = new Euler().setFromQuaternion(held, 'YXZ');
  expect(angles.x).toBeCloseTo(sign * -25 * Math.PI / 180);
  expect(angles.y).toBeCloseTo(Math.atan2(-.2, .7));
  expect(angles.z).toBeCloseTo(0);
  panel.rotation.set(.9, .2, .6);
  grip.finish();
  expect(panel.quaternion.angleTo(held)).toBeLessThan(1e-7);
});
