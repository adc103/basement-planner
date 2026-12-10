import { describe, expect, it, vi } from 'vitest';
import { Group, type UIKitMLAsset } from '@iwsdk/core';
import { WorkspaceKeyboard } from '../src/ui/workspace-keyboard';
import { feedback } from '../src/input/feedback';
import { loadSharpTextLayers, setSharpTextLayers, sharpTextLayersEnabled, SHARP_TEXT_KEY } from '../src/app/panel-layer-preference';

describe('opt-in compositor preference',()=>{
  it('defaults off, persists changes and tolerates unavailable storage',()=>{
    const values=new Map<string,string>();
    const storage={getItem:(key:string)=>values.get(key)??null,setItem:(key:string,value:string)=>{values.set(key,value);}};
    expect(loadSharpTextLayers(storage)).toBe(false);
    setSharpTextLayers(true,storage);
    expect(values.get(SHARP_TEXT_KEY)).toBe('true');
    expect(loadSharpTextLayers(storage)).toBe(true);
    setSharpTextLayers(false,storage);
    expect(sharpTextLayersEnabled()).toBe(false);
    expect(loadSharpTextLayers({getItem(){throw Error('storage unavailable');}})).toBe(false);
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
