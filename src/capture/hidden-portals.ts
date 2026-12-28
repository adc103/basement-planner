import { Vector4 } from '@iwsdk/core';
import type { HiddenRegion } from '../core/plan.js';
import { HIDDEN_EXCLUSION_PAD_IN as PAD } from '../core/hidden-regions.js';
import { INCH_M } from '../core/units.js';
import type { HideTarget } from '../core/hide-fill.js';
import type { PlanTransform } from '../core/alignment.js';
export const MAX_HIDDEN_SCAN_REGIONS = 8;
/** Prepare offscreen candidates independently of visible scan portals. */
export const hiddenPortalState = {
  regions: [] as HiddenRegion[],
  key: '',
  candidates: [] as HiddenRegion[],
  /** The same areas as the scan worker takes them. */
  targets: [] as HideTarget[],
  candidateKey: '',
  /** Any of what the scan stands in for is in sight. */
  inView: false,
};
export function syncReadyHiddenRegions(state: Pick<typeof hiddenPortalState, 'regions' | 'candidates' | 'key'>, ready: (id: string) => boolean): boolean {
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
// Whether a splat can show in a hidden object's pixels at all: near the line from the eye through it.
// The stencil decides the exact pixels; this only saves drawing the rest of the room.
bool hiddenShows(vec3 p, vec3 eye){
 bool near=false;
 vec3 d=normalize(p-eye);
 for(int i=0;i<${MAX_HIDDEN_SCAN_REGIONS};i++){
  if(i>=hiddenCount)break;
  vec3 a=hiddenCenters[i].xyz-eye;
  float reach=length(hiddenExtents[i].xyz)+1.0,along=dot(a,d);
  near=near||dot(a,a)<reach*reach||(along>0.&&dot(a,a)-along*along<reach*reach);
 }
 return near;
}
`;
