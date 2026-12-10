import { createSystem } from '@iwsdk/core';
import { statusBus } from '../app/status-bus.js';

export type FeedbackKind = 'hover'|'snap'|'detent'|'flush'|'commit'|'delete'|'shutter'|'error';
type Hand = 'left'|'right';
type Edge = string | number | boolean | null;
type HapticPad = {
  hapticActuators?: readonly { pulse(intensity:number, duration:number): Promise<unknown> | void }[];
  vibrationActuator?: { playEffect(type:string, params: { duration:number; strongMagnitude:number; weakMagnitude:number }): Promise<unknown> | void };
};
const patterns: Record<FeedbackKind, readonly [number,number,number,number]> = {
  hover:[.35,18,950,3], snap:[.55,25,1250,5], detent:[.45,22,1050,4],
  flush:[.75,35,145,10], commit:[.65,30,210,9], delete:[.65,30,310,8],
  shutter:[.55,22,1800,7], error:[.85,40,380,10],
};
const KEY = 'bp:sound-effects';
const swallow = () => {};
export class SpatialFeedback {
  private session: XRSession | null = null;
  private audio?: AudioContext;
  private last = { left: -Infinity, right: -Infinity };
  private readonly edges: Record<Hand, Partial<Record<FeedbackKind, Edge>>> = { left:{},right:{} };
  soundEffects = true;
  haptics = true;
  constructor(private readonly clock: () => number = () => performance.now()) {
    try { this.soundEffects = localStorage.getItem(KEY) !== 'false'; this.haptics=localStorage.getItem('bp:haptics')!=='false'; } catch {}
  }
  attach(session: XRSession | null): void {
    this.session = session;
    this.last.left = this.last.right = -Infinity;
    for (const kind in patterns) {
      this.edges.left[kind as FeedbackKind] = null;
      this.edges.right[kind as FeedbackKind] = null;
    }
  }
  setSoundEffects(enabled:boolean):void {
    this.soundEffects=enabled;
    try { localStorage.setItem(KEY,String(enabled)); } catch {}
    if(!enabled) void this.audio?.suspend().catch(swallow);
  }
  setHaptics(enabled:boolean):void {
    this.haptics=enabled;
    try{localStorage.setItem('bp:haptics',String(enabled));}catch{}
  }
  /** Invoke from trusted input events; never create an audio context per frame. */
  unlock = ():void => {
    if (!this.soundEffects || typeof AudioContext === 'undefined') return;
    try {
      this.audio ??= new AudioContext();
      if (this.audio.state === 'suspended') void this.audio.resume().catch(swallow);
    } catch {}
  };
  edge(kind:FeedbackKind, target:Edge, hand:Hand='right'):void {
    if (this.edges[hand][kind] === target) return;
    this.edges[hand][kind] = target;
    if (target !== null && target !== false && target !== '') this.emit(kind,hand);
  }
  emit(kind:FeedbackKind, hand:Hand='right'):void {
    const now=this.clock();
    if (now-this.last[hand]<45) return;
    this.last[hand]=now;
    const [strength,duration,hz,ms]=patterns[kind];
    try {
      const sources=this.session?.inputSources;
      if(this.haptics&&sources) for(const source of sources){
        if(source.handedness!==hand)continue;
        const pad=source.gamepad as HapticPad | undefined;
        const actuator=pad?.hapticActuators?.[0];
        if(actuator) void Promise.resolve(actuator.pulse(strength,duration)).catch(swallow);
        else if(pad?.vibrationActuator) void Promise.resolve(pad.vibrationActuator.playEffect('dual-rumble',{duration,strongMagnitude:strength,weakMagnitude:strength*.5})).catch(swallow);
        break;
      }
    } catch {}
    if(!this.soundEffects || this.audio?.state!=='running')return;
    this.tick(hz,ms,0);
    if(kind==='error')this.tick(hz*.82,ms,.028);
  }
  private tick(hz:number,ms:number,delay:number):void {
    const audio=this.audio!;
    try {
      const osc=audio.createOscillator(),gain=audio.createGain(),filter=audio.createBiquadFilter();
      const start=audio.currentTime+delay,end=start+ms/1000;
      osc.type='triangle';osc.frequency.setValueAtTime(hz,start);
      filter.type='lowpass';filter.frequency.value=2200;
      gain.gain.setValueAtTime(.0001,start);
      gain.gain.linearRampToValueAtTime(.035,start+.001);
      gain.gain.exponentialRampToValueAtTime(.0001,end);
      osc.connect(filter);filter.connect(gain);gain.connect(audio.destination);
      osc.onended=()=>{osc.disconnect();filter.disconnect();gain.disconnect();};
      osc.start(start);osc.stop(end);
    } catch {}
  }
  dispose():void {
    this.attach(null);
    const audio=this.audio;this.audio=undefined;
    if(audio) void audio.close().catch(swallow);
  }
}
export const feedback = new SpatialFeedback();

export class FeedbackSystem extends createSystem({}) {
  init():void {
    const xr=this.world.renderer.xr;
    let session:XRSession|null=null;
    const end=()=>{
      session?.removeEventListener('selectstart',feedback.unlock);
      session?.removeEventListener('squeezestart',feedback.unlock);
      session=null;
      feedback.dispose();
      statusBus.reset();
    };
    const start=()=>{
      // Do not close the context unlocked by the Enter AR DOM gesture.
      session?.removeEventListener('selectstart',feedback.unlock);
      session?.removeEventListener('squeezestart',feedback.unlock);
      session=xr.getSession();
      feedback.attach(session);
      session?.addEventListener('selectstart',feedback.unlock);
      session?.addEventListener('squeezestart',feedback.unlock);
    };
    xr.addEventListener('sessionstart',start);xr.addEventListener('sessionend',end);
    document.addEventListener('pointerdown',feedback.unlock);
    document.addEventListener('click',feedback.unlock);
    this.cleanupFuncs.push(()=>{
      xr.removeEventListener('sessionstart',start);xr.removeEventListener('sessionend',end);
      document.removeEventListener('pointerdown',feedback.unlock);document.removeEventListener('click',feedback.unlock);end();
    });
    if(xr.getSession())start();
  }
}
