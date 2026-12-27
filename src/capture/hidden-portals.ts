import { Vector4 } from '@iwsdk/core';
import type { HiddenRegion } from '../core/plan.js';
import { HIDDEN_EXCLUSION_PAD_IN as PAD } from '../core/hidden-regions.js';
import { INCH_M } from '../core/units.js';
import type { PlanTransform } from '../core/alignment.js';
export const MAX_HIDDEN_SCAN_REGIONS = 8;
/** Prepare offscreen candidates independently of visible scan portals. */
export const hiddenPortalState = {
  regions: [] as HiddenRegion[],
  key: '',
  candidates: [] as HiddenRegion[],
  candidateKey: '',
};
export function syncReadyHiddenRegions(state: typeof hiddenPortalState, ready: (id: string) => boolean): boolean {
  let n = 0,
    changed = false;
  for (const r of state.candidates) {
    if (!ready(r.id)) continue;
    if (state.regions[n] !== r) {
      state.regions[n] = r;
      changed = true;
    }
    n++;
  }
  if (state.regions.length !== n) {
    state.regions.length = n;
    changed = true;
  }
  if (changed) state.key = state.regions.map((r) => r.id).join('|');
  return changed;
}
export const hiddenClip = {
  hiddenCount: { value: 0 },
  hiddenCenters: { value: Array.from({ length: MAX_HIDDEN_SCAN_REGIONS }, () => new Vector4()) },
  hiddenExtents: { value: Array.from({ length: MAX_HIDDEN_SCAN_REGIONS }, () => new Vector4()) },
};
export function writeHiddenClip(regions: readonly HiddenRegion[], t: PlanTransform): void {
  const c = Math.cos(t.theta),
    s = Math.sin(t.theta);
  const n = Math.min(regions.length, MAX_HIDDEN_SCAN_REGIONS);
  for (let i = 0; i < n; i++) {
    const r = regions[i],
      x = r.x * INCH_M,
      z = r.y * INCH_M;
    hiddenClip.hiddenCenters.value[i].set(
      c * x - s * z + t.tx,
      (r.z + (r.height + PAD) / 2) * INCH_M,
      s * x + c * z + t.tz,
      r.yaw + t.theta,
    );
    hiddenClip.hiddenExtents.value[i].set((r.width / 2 + PAD) * INCH_M, ((r.height + PAD) / 2) * INCH_M, (r.depth / 2 + PAD) * INCH_M, 0);
  }
  hiddenClip.hiddenCount.value = n;
}
export const HIDDEN_CLIP_GLSL = `
uniform int hiddenCount;
uniform vec4 hiddenCenters[${MAX_HIDDEN_SCAN_REGIONS}];
uniform vec4 hiddenExtents[${MAX_HIDDEN_SCAN_REGIONS}];
bool hiddenShows(vec3 p, vec3 eye){
 bool behind=false;
 for(int i=0;i<${MAX_HIDDEN_SCAN_REGIONS};i++){
  if(i>=hiddenCount)break;
  vec4 frame=hiddenCenters[i];vec3 h=hiddenExtents[i].xyz;
  float c=cos(frame.w),s=sin(frame.w);
  vec3 a=eye-frame.xyz,b=p-frame.xyz;
  a=vec3(c*a.x+s*a.z,a.y,-s*a.x+c*a.z);
  b=vec3(c*b.x+s*b.z,b.y,-s*b.x+c*b.z);
  if(all(lessThanEqual(abs(b),h)))return false;
  vec3 d=b-a;
  vec3 safeD=vec3(abs(d.x)<1e-7?1e-7:d.x,abs(d.y)<1e-7?1e-7:d.y,abs(d.z)<1e-7?1e-7:d.z);
  vec3 lo=(-h-a)/safeD,hi=(h-a)/safeD;
  vec3 enter=min(lo,hi),exit=max(lo,hi);
  float near=max(max(enter.x,enter.y),enter.z),far=min(min(exit.x,exit.y),exit.z);
  behind=behind||(far>=max(0.,near)&&far>0.&&far<1.);
 }
 return behind;
}
`;
