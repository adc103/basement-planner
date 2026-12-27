import { HiddenRegionSchema,newId,type Fixture,type HiddenRegion,type Plan } from './plan.js';
import { fixtureTop } from './fixtures.js';
import type { PlanTransform } from './alignment.js';
import type { Ray3 } from './pick.js';
import { INCH_M } from './units.js';

export function regionForFixture(plan:Plan,fixture:Fixture):HiddenRegion|undefined{
 if(fixture.shape!=='box'||fixture.kind!=='real')return;
 return HiddenRegionSchema.parse({id:newId('hide'),label:fixture.label||fixture.category,x:fixture.x,y:fixture.y,z:fixture.z,width:fixture.width,depth:fixture.depth,height:fixtureTop(plan,fixture)-fixture.z,yaw:fixture.yaw,fixtureId:fixture.id});
}
export function containsRegionPoint(r:HiddenRegion,x:number,y:number,z:number,pad=0):boolean{
 const dx=x-r.x,dy=y-r.y,c=Math.cos(r.yaw),s=Math.sin(r.yaw);
 return Math.abs(dx*c+dy*s)<=r.width/2+pad&&Math.abs(-dx*s+dy*c)<=r.depth/2+pad&&z>=r.z-pad&&z<=r.z+r.height+pad;
}
export function coveredByHiddenRegion(r:HiddenRegion,center:readonly number[],size:readonly number[],footprint?:readonly {x:number;y:number}[]):boolean{
 if(footprint?.length)return footprint.every(p=>containsRegionPoint(r,p.x,p.y,r.z,1));
 for(const sx of [-1,1])for(const sy of [-1,1]){
  const dx=center[0]+sx*size[0]/2,dy=center[1]+sy*size[1]/2;
  if(!containsRegionPoint(r,dx,dy,r.z,1))return false;
 }
 return true;
}
export interface HiddenRegionHit { region: HiddenRegion; distance: number }

/** Ray-box slab intersection in plan inches, with distance in world meters.
 * Callers that pick every frame can reuse the output. */
export function pickHiddenRegion(
  plan: Plan, t: PlanTransform, ray: Ray3, maxDistance = 15, output?: HiddenRegionHit,
): HiddenRegionHit | null {
  const c = Math.cos(t.theta) / INCH_M, s = Math.sin(t.theta) / INCH_M;
  const wx = ray.origin.x - t.tx, wz = ray.origin.z - t.tz;
  const x = c * wx + s * wz, y = -s * wx + c * wz, z = ray.origin.y / INCH_M;
  const dx = c * ray.dir.x + s * ray.dir.z, dy = -s * ray.dir.x + c * ray.dir.z;
  const dz = ray.dir.y / INCH_M;
  let closest: HiddenRegion | undefined;
  let distance = maxDistance;
  for (const region of plan.hiddenRegions) {
    const cos = Math.cos(region.yaw), sin = Math.sin(region.yaw);
    const rx = x - region.x, ry = y - region.y;
    let near = 0, far = distance;
    for (let axis = 0; axis < 3; axis++) {
      const origin = axis === 0 ? rx * cos + ry * sin : axis === 1 ? -rx * sin + ry * cos : z - region.z;
      const direction = axis === 0 ? dx * cos + dy * sin : axis === 1 ? -dx * sin + dy * cos : dz;
      const half = axis === 0 ? region.width / 2 : region.depth / 2;
      const low = axis === 2 ? 0 : -half, high = axis === 2 ? region.height : half;
      if (Math.abs(direction) < 1e-9) {
        if (origin < low || origin > high) { near = Infinity; break; }
      } else {
        const a = (low - origin) / direction, b = (high - origin) / direction;
        near = Math.max(near, Math.min(a, b));
        far = Math.min(far, Math.max(a, b));
        if (near > far) break;
      }
    }
    if (near <= far) { closest = region; distance = near; }
  }
  if (!closest) return null;
  if (!output) return { region: closest, distance };
  output.region = closest;
  output.distance = distance;
  return output;
}

export function hiddenBoundsSignature(r:HiddenRegion):string{return [r.x,r.y,r.z,r.width,r.depth,r.height,r.yaw].join('|');}

export function sameHiddenBounds(a: HiddenRegion, b: HiddenRegion): boolean {
 return a.x === b.x && a.y === b.y && a.z === b.z && a.width === b.width &&
   a.depth === b.depth && a.height === b.height && a.yaw === b.yaw;
}

/** Pad sides and tabletop but retain the lower surface for reconstruction. */
export const HIDDEN_EXCLUSION_PAD_IN=2.5;
export function containsHiddenObjectSplat(r:HiddenRegion,x:number,y:number,z:number):boolean{
 const dx=x-r.x,dy=y-r.y,c=Math.cos(r.yaw),s=Math.sin(r.yaw),pad=HIDDEN_EXCLUSION_PAD_IN;
 return Math.abs(dx*c+dy*s)<=r.width/2+pad&&Math.abs(-dx*s+dy*c)<=r.depth/2+pad&&z>=r.z&&z<=r.z+r.height+pad;
}
