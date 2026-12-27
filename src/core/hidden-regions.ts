import { HiddenRegionSchema,newId,type Fixture,type HiddenRegion,type Plan } from './plan.js';
import { fixtureTop } from './fixtures.js';
import type { PlanTransform } from './alignment.js';
import type { Ray3 } from './pick.js';
import { INCH_M } from './units.js';

export function regionForFixture(plan: Plan, fixture: Fixture): HiddenRegion | undefined {
  if (fixture.shape !== 'box' || fixture.kind !== 'real') return;
  return plan.hiddenRegions.find(region => region.fixtureId === fixture.id) ?? HiddenRegionSchema.parse({
    id: newId('hide'), label: fixture.label || fixture.category,
    x: fixture.x, y: fixture.y, z: fixture.z, width: fixture.width, depth: fixture.depth,
    height: fixtureTop(plan, fixture) - fixture.z, yaw: fixture.yaw, fixtureId: fixture.id,
  });
}

/** The inspector and proposal review commit the same hidden-region edits. */
export function saveHiddenRegion(plan: Plan, region: HiddenRegion): void {
  const index = plan.hiddenRegions.findIndex(item => item.id === region.id);
  if (plan.hiddenRegions[index]?.locked) throw Error('That hidden region is locked.');
  if (region.fixtureId) {
    if (!plan.fixtures.some(f => f.id === region.fixtureId && f.kind === 'real' && f.shape === 'box'))
      throw Error('Choose an actual real box fixture.');
    if (plan.hiddenRegions.some(item => item.id !== region.id && item.fixtureId === region.fixtureId))
      throw Error('That object already has a hidden area. Use its existing area.');
  }
  if (index < 0) plan.hiddenRegions.push(region);
  else plan.hiddenRegions[index] = region;
}

export function restoreHiddenRegion(plan: Plan, id: string): void {
  const index = plan.hiddenRegions.findIndex(item => item.id === id);
  if (index < 0 || plan.hiddenRegions[index]?.locked)
    throw Error('Choose an existing unlocked hidden region.');
  plan.hiddenRegions.splice(index, 1);
}

export function fixtureHiddenInDesign(plan: Plan, id: string): boolean {
  return plan.hiddenRegions.some(region => region.fixtureId === id);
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
/** Inches from a floor position to the area's footprint, 0 inside it. */
export function hiddenRegionDistance(r:HiddenRegion,x:number,y:number):number{
 const dx=x-r.x,dy=y-r.y,c=Math.cos(r.yaw),s=Math.sin(r.yaw);
 return Math.hypot(Math.max(0,Math.abs(dx*c+dy*s)-r.width/2),Math.max(0,Math.abs(-dx*s+dy*c)-r.depth/2));
}
/** The real object comes back from the top down as you walk toward it: untouched
 * at REVEAL_FROM_IN, all of it by REVEAL_BY_IN, before a leg can reach it. */
export const REVEAL_FROM_IN=36,REVEAL_BY_IN=24;
export function hiddenShare(distanceIn:number):number{
 return Math.max(0,Math.min(1,(distanceIn-REVEAL_BY_IN)/(REVEAL_FROM_IN-REVEAL_BY_IN)));
}
/** Hidden areas go with the furniture they hide when a room scan finds it moved or
 * resized. An area you adjusted keeps its adjustment, and a locked one stays put. */
export function followFixtures(regions:readonly HiddenRegion[],before:readonly Fixture[],after:readonly Fixture[]):HiddenRegion[]{
 let changed=false;
 const next=regions.map(r=>{
  if(r.locked||!r.fixtureId)return r;
  const a=before.find(f=>f.id===r.fixtureId),b=after.find(f=>f.id===r.fixtureId);
  if(!a||!b||a===b||a.shape!=='box'||b.shape!=='box')return r;
  if(a.x===b.x&&a.y===b.y&&a.z===b.z&&a.width===b.width&&a.depth===b.depth&&a.height===b.height&&a.yaw===b.yaw)return r;
  const turn=b.yaw-a.yaw,c=Math.cos(turn),s=Math.sin(turn),x=r.x-a.x,y=r.y-a.y;
  const moved=HiddenRegionSchema.safeParse({...r,x:b.x+c*x-s*y,y:b.y+s*x+c*y,z:Math.max(0,r.z+b.z-a.z),yaw:r.yaw+turn,
   width:Math.max(6,r.width+b.width-a.width),depth:Math.max(6,r.depth+b.depth-a.depth),height:Math.max(6,r.height+b.height-a.height)});
  if(!moved.success)return r;
  changed=true;
  return moved.data;
 });
 return changed?next:regions as HiddenRegion[];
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

/** Room scans box furniture a little tight, so what is covered reaches past the sides
 * and top. Not below: the lower surface is kept for reconstruction. */
export const HIDDEN_EXCLUSION_PAD_IN=2.5;
export function containsHiddenObjectSplat(r:HiddenRegion,x:number,y:number,z:number):boolean{
 const dx=x-r.x,dy=y-r.y,c=Math.cos(r.yaw),s=Math.sin(r.yaw),pad=HIDDEN_EXCLUSION_PAD_IN;
 return Math.abs(dx*c+dy*s)<=r.width/2+pad&&Math.abs(-dx*s+dy*c)<=r.depth/2+pad&&z>=r.z&&z<=r.z+r.height+pad;
}
