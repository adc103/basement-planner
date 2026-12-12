import { DirectionalLight, HemisphereLight } from '@iwsdk/core';
import { describe, expect, it, vi } from 'vitest';
import { AdaptiveLighting, LightProbeState } from '../src/plan/light-estimation';
import { SplatFoveation } from '../src/capture/splat-system';
import { withOptionalLightEstimation } from '../src/app/no-boundary';
import { clampSceneBrightness, readSceneBrightness, saveSceneBrightness, sceneBrightness, SCENE_BRIGHTNESS_KEY } from '../src/app/workspace-preferences';

describe('optional AR light estimation',()=>{
  it('requests the feature only in AR, honors opt-out and preserves existing options',()=>{
    const init={optionalFeatures:['depth-sensing','bounded-floor'],requiredFeatures:['local-floor']};
    expect(withOptionalLightEstimation('immersive-ar',init,new Set())).toMatchObject({optionalFeatures:['depth-sensing','light-estimation'],requiredFeatures:['local-floor']});
    expect(withOptionalLightEstimation('immersive-ar',init,new Set(['light-estimation']))?.optionalFeatures).toEqual(['depth-sensing']);
    expect(withOptionalLightEstimation('immersive-vr',init,new Set())?.optionalFeatures).toEqual(['depth-sensing']);
    expect(init.optionalFeatures).toEqual(['depth-sensing','bounded-floor']);
  });
  it('falls back when unavailable or denied and ignores a probe that resolves after exit',async()=>{
    const state=new LightProbeState();
    await state.start({});
    expect(state.estimate(null)).toBeNull();
    await state.start({requestLightProbe:()=>Promise.reject(Error('unsupported'))});
    expect(state.probe).toBeUndefined();
    let resolve!:(probe:object)=>void;
    const pending=state.start({requestLightProbe:()=>new Promise(r=>{resolve=r;})});
    state.end();resolve({});await pending;
    expect(state.probe).toBeUndefined();
    const probe={};await state.start({requestLightProbe:async()=>probe});
    const estimate={primaryLightDirection:{x:1,y:0,z:0},primaryLightIntensity:{x:1,y:.5,z:.25},sphericalHarmonicsCoefficients:new Float32Array([.4,.3,.2])};
    const getLightEstimate=vi.fn(()=>estimate);
    expect(state.estimate({getLightEstimate})).toBe(estimate);expect(getLightEstimate).toHaveBeenCalledWith(probe);
    state.end();expect(state.estimate({getLightEstimate})).toBeNull();
  });
  it('damps color, direction and brightness, then falls back to authored lights',()=>{
    const key=new DirectionalLight(0xffffff,.85);key.position.set(0,4,0);
    const fill=new HemisphereLight(0xffffff,0x555555,1);
    const lighting=new AdaptiveLighting(key,fill);
    const estimate={primaryLightDirection:{x:1,y:0,z:0},primaryLightIntensity:{x:.4,y:.2,z:.1},sphericalHarmonicsCoefficients:new Float32Array([.3,.2,.1])};
    lighting.update(.1,estimate,1);
    expect(key.intensity).toBeLessThan(.85);expect(key.intensity).toBeGreaterThan(.4);
    expect(key.position.x).toBeGreaterThan(0);expect(key.position.x).toBeLessThan(4);
    expect(key.color.r).toBeGreaterThan(key.color.b);expect(fill.color.r).toBeGreaterThan(fill.color.b);
    for(let i=0;i<100;i++)lighting.update(.1,estimate,.5);
    expect(key.intensity).toBeCloseTo(.2);expect(fill.intensity).toBeCloseTo(.15);expect(key.position.x).toBeCloseTo(4);
    for(let i=0;i<100;i++)lighting.update(.1,null,1);
    expect(key.intensity).toBeCloseTo(.85);expect(fill.intensity).toBeCloseTo(1);expect(key.position.y).toBeCloseTo(4);
    lighting.restore();expect(key.position.toArray()).toEqual([0,4,0]);
  });
});
it('clamps and persists independent scene brightness, with a safe default',()=>{
  const values=new Map<string,string>();
  const storage={getItem:(k:string)=>values.get(k)??null,setItem:(k:string,v:string)=>{values.set(k,v);}};
  expect(readSceneBrightness(storage)).toBe(1);
  try{
    expect(saveSceneBrightness(1.15,storage)).toBe(true);
    expect(sceneBrightness()).toBe(1.15);expect(values.get(SCENE_BRIGHTNESS_KEY)).toBe('1.15');expect(readSceneBrightness(storage)).toBe(1.15);
    expect(clampSceneBrightness(.1)).toBe(.5);expect(clampSceneBrightness(5)).toBe(1.5);
    values.set(SCENE_BRIGHTNESS_KEY,'invalid');expect(readSceneBrightness(storage)).toBe(1);
  }finally{saveSceneBrightness(1,storage);}
});
it('restores fixed foveation on hide, layer switch or exit and tolerates unsupported layers',()=>{
  const f=new SplatFoveation(),a={fixedFoveation:.25},b={fixedFoveation:.6};
  f.update(a,true);expect(a.fixedFoveation).toBe(1);
  f.update(a,true);f.update(a,false);expect(a.fixedFoveation).toBe(.25);
  f.update(a,true);f.update(b,true);expect(a.fixedFoveation).toBe(.25);expect(b.fixedFoveation).toBe(1);
  f.restore();expect(b.fixedFoveation).toBe(.6);
  expect(()=>f.update({},true)).not.toThrow();
  expect(()=>f.update(Object.freeze({fixedFoveation:.2}),true)).not.toThrow();
  expect(()=>f.update(null,false)).not.toThrow();
});
