import { expect,it,vi } from 'vitest';
import { SpatialFeedback } from '../src/input/feedback';
it('pulses only on target changes, snap transitions and detent changes, with shared per-hand cooldown',()=>{
  let now=0;const pulse=vi.fn().mockResolvedValue(true);
  const f=new SpatialFeedback(()=>now);
  f.attach({inputSources:[{handedness:'right',gamepad:{hapticActuators:[{pulse}]}}]} as unknown as XRSession);
  f.edge('hover','wall-1');f.edge('hover','wall-1');
  now=50;f.edge('hover','wall-1');expect(pulse).toHaveBeenCalledTimes(1);
  f.edge('hover','wall-2');expect(pulse).toHaveBeenCalledTimes(2);
  now=60;f.edge('snap','endpoint');expect(pulse).toHaveBeenCalledTimes(2);
  now=100;f.edge('snap','endpoint');expect(pulse).toHaveBeenCalledTimes(2);
  f.edge('snap',null);f.edge('snap','endpoint');expect(pulse).toHaveBeenCalledTimes(3);
  now=160;f.edge('detent',0);f.edge('detent',0);expect(pulse).toHaveBeenCalledTimes(4);
  now=210;f.edge('detent',1);expect(pulse).toHaveBeenCalledTimes(5);
  f.dispose();
});
it('uses standard rumble fallback and tolerates unavailable audio and haptics',()=>{
  const playEffect=vi.fn();
  const f=new SpatialFeedback();
  f.attach({inputSources:[{handedness:'left',gamepad:{vibrationActuator:{playEffect}}}]} as unknown as XRSession);
  f.emit('commit','left');expect(playEffect).toHaveBeenCalledWith('dual-rumble',expect.objectContaining({duration:30}));
  f.attach(null);expect(()=>{f.unlock();f.emit('error');f.setSoundEffects(false);f.dispose();}).not.toThrow();
});

it('unlocks one audio context, synthesizes short tones and closes cleanly',()=>{
  const stop=vi.fn(),disconnect=vi.fn(),close=vi.fn().mockResolvedValue(undefined);
  const node=()=>({connect:vi.fn(),disconnect,frequency:{value:0,setValueAtTime:vi.fn()},gain:{setValueAtTime:vi.fn(),linearRampToValueAtTime:vi.fn(),exponentialRampToValueAtTime:vi.fn()},start:vi.fn(),stop,onended:null as null|(()=>void)});
  const osc=node(),filter=node(),gain=node();
  const createOscillator=vi.fn(()=>osc);
  const Audio=vi.fn(function(){return {state:'running',currentTime:1,destination:{},createOscillator,createBiquadFilter:()=>filter,createGain:()=>gain,suspend:vi.fn().mockResolvedValue(undefined),close};});
  vi.stubGlobal('AudioContext',Audio);
  let time=0;
  try{
    const f=new SpatialFeedback(()=>time);
    f.unlock();f.attach({inputSources:[]} as unknown as XRSession);f.unlock();expect(Audio).toHaveBeenCalledTimes(1);
    f.emit('snap');expect(createOscillator).toHaveBeenCalledTimes(1);expect(stop).toHaveBeenCalledWith(1.005);
    osc.onended?.();expect(disconnect).toHaveBeenCalledTimes(3);
    time=50;f.emit('error');expect(createOscillator).toHaveBeenCalledTimes(3);
    f.setSoundEffects(false);time=100;f.emit('commit');expect(createOscillator).toHaveBeenCalledTimes(3);
    f.dispose();expect(close).toHaveBeenCalledTimes(1);
  }finally{vi.unstubAllGlobals();}
});

it('persists mute preference without storing any audio data',()=>{
 const values=new Map<string,string>();
 vi.stubGlobal('localStorage',{getItem:(k:string)=>values.get(k)??null,setItem:(k:string,v:string)=>values.set(k,v)});
 try{
  const f=new SpatialFeedback();expect(f.soundEffects).toBe(true);
  f.setSoundEffects(false);expect(new SpatialFeedback().soundEffects).toBe(false);
  f.setSoundEffects(true);expect(new SpatialFeedback().soundEffects).toBe(true);
 }finally{vi.unstubAllGlobals();}
});

it('uses Quest-strength pulses and respects independent haptics preference',()=>{
 let now=0;const pulse=vi.fn();const f=new SpatialFeedback(()=>now);
 f.attach({inputSources:[{handedness:'right',gamepad:{hapticActuators:[{pulse}]}}]} as unknown as XRSession);
 f.emit('hover');expect(pulse).toHaveBeenCalledWith(.35,18);
 now=50;f.emit('error');expect(pulse).toHaveBeenCalledWith(.85,40);
 f.setHaptics(false);now=100;f.emit('commit');expect(pulse).toHaveBeenCalledTimes(2);
 f.setHaptics(true);now=150;f.emit('flush');expect(pulse).toHaveBeenLastCalledWith(.75,35);
});

it('persists haptics independently of sounds',()=>{
 const map=new Map<string,string>();
 vi.stubGlobal('localStorage',{getItem:(key:string)=>map.get(key)??null,setItem:(key:string,value:string)=>map.set(key,value)});
 try{const f=new SpatialFeedback();f.setHaptics(false);expect(new SpatialFeedback().haptics).toBe(false);expect(new SpatialFeedback().soundEffects).toBe(true);f.setHaptics(true);expect(new SpatialFeedback().haptics).toBe(true);}finally{vi.unstubAllGlobals();}
});
