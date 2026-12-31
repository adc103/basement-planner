import type { Height, Point, RoomSnapshot, Wall } from './room-map.js';
import type { MeasuredCorner } from './local-corner.js';

type Horizontal = RoomSnapshot['horizontal'][number];

/** Intersect the actual controller ray with the measured horizontal ceiling.
 * Depth at the crease itself can be a mixed wall/ceiling/foreground pixel. */
export function ceilingRay(origin: Point, direction: Point, y: number, out: Point): number | null {
  if (direction[1] < .15) return null;
  const t = (y - origin[1]) / direction[1];
  if (!(t >= .15 && t <= 6)) return null;
  out[0] = origin[0] + direction[0] * t;
  out[1] = y;
  out[2] = origin[2] + direction[2] * t;
  return t;
}

function near(h: Horizontal, x: number, z: number): boolean {
  for (const p of h.points) if ((p[0] - x) ** 2 + (p[2] - z) ** 2 <= .75 ** 2) return true;
  return false;
}

/** Only a substantial live horizontal patch near the aim can set the height.
 * Prefer the broadest spatial support, not a small higher depth artifact. */
export function ceilingAt(map: RoomSnapshot, origin: Point, direction: Point, out: Point): Horizontal | null {
  if (direction[1] < .15) return null;
  let best: Horizontal | null = null;
  for (const h of map.horizontal) {
    if (!h.ceiling || h.points.length < 20 || (best && (h.points.length < best.points.length ||
      (h.points.length === best.points.length && h.views <= best.views)))) continue;
    const t = (h.y - origin[1]) / direction[1];
    if (!(t >= .15 && t <= 6) || !near(h, origin[0] + direction[0] * t, origin[2] + direction[2] * t)) continue;
    best = h;
  }
  if (best) ceilingRay(origin, direction, best.y, out);
  return best;
}

function floorAt(map: RoomSnapshot): Height {
  // Wall Lab's gravity-aligned frame is already levelled to local-floor.
  let best: Horizontal | undefined;
  for (const h of map.horizontal) {
    if (!h.ceiling && Math.abs(h.y) < .15 && h.points.length >= 12 && (!best || h.points.length > best.points.length)) best = h;
  }
  return best ? {y: best.y, measured: true} : {y: 0, measured: false};
}

/** User-confirmed measured endpoints define the wall. No other wall,
 * orthogonality constraint, or estimated boundary may change either point. */
export function wallFromCorners(first: Point, second: Point, floor: Height, eye: Point, id: number, preview = false): Wall | null {
  const dx = second[0] - first[0], dz = second[2] - first[2], len = Math.hypot(dx, dz);
  if (!(len >= .25) || !(Math.min(first[1],second[1]) - floor.y > .25)) return null;
  let nx = dz / len, nz = -dx / len;
  const reverse = nx * (eye[0] - first[0]) + nz * (eye[2] - first[2]) < 0;
  if (reverse) { nx = -nx; nz = -nz; }
  const a = reverse ? second : first, b = reverse ? first : second;
  const t = (p: Point) => -nz * p[0] + nx * p[2];
  return {
    id: 'corners:' + id, plane: -id, aliases: [], n: [nx, nz], d: nx * first[0] + nz * first[2],
    a: [a[0], a[2]], b: [b[0], b[2]], bottom: {...floor}, top: {y: (first[1]+second[1])/2, measured: true}, topEnds:[a[1],b[1]],
    ends: [{kind: preview && a === second ? 'observed' : 'confirmed', at: t(a)},
      {kind: preview && b === second ? 'observed' : 'confirmed', at: t(b)}],
    views: 0, rms: 0, ready: !preview, scene: false, conflict: false,
  };
}

function rayDistance(point:Point, origin:Point, direction:Point):number {
  const x=point[0]-origin[0],y=point[1]-origin[1],z=point[2]-origin[2];
  const t=x*direction[0]+y*direction[1]+z*direction[2];
  return t>=.15&&t<=6?Math.hypot(x-t*direction[0],y-t*direction[1],z-t*direction[2]):Infinity;
}

/** Select by distance to the controller ray itself, not distance to an
 * intersection with the rough search-height plane. */
export function selectCorner(measurement: Point | undefined, origin: Point, direction: Point, out: Point, radius=.30): boolean {
  if(!measurement||rayDistance(measurement,origin,direction)>radius)return false;
  out[0]=measurement[0];out[1]=measurement[1];out[2]=measurement[2];
  return true;
}

/** A depth-only auto-fit can reject a contradictory pair of depth faces.
 * Explicitly chosen RGB/aimed corners have no such plane veto: the visible
 * preview and the second deliberate trigger define the wall. */
export function sameWall(a:MeasuredCorner,b:MeasuredCorner):boolean {
  const dx=b.point[0]-a.point[0],dz=b.point[2]-a.point[2],len=Math.hypot(dx,dz);
  if(len<.25)return false;
  if(!a.normals||!b.normals)return true;
  // A local fit can have angular noise even when the junction position is
  // repeatable. This is a topology check, not a second plane estimator.
  // Allow about seven degrees, but require the same observed face at both ends.
  for(const n of a.normals)for(const m of b.normals){
    if(Math.abs(n[0]*m[0]+n[1]*m[1])>.97&&
      Math.abs(n[0]*dx+n[1]*dz)<.12*len&&Math.abs(m[0]*dx+m[1]*dz)<.12*len)return true;
  }
  return false;
}

/** A corner selection is always the visible ceiling aim, optionally snapped
 * to a nearby measured corner. An unavailable or incompatible fit cannot
 * block the user's deliberate selection. Reuse the supplied aim object. */
export function cornerAtAim(placement:CornerPlacement,aim:MeasuredCorner,measured:MeasuredCorner|null,origin:Point,direction:Point,out:Point):MeasuredCorner {
  if(measured&&placement.canSelect(measured)&&selectCorner(measured.point,origin,direction,out,measured.source==='rgb'?.18:.30))return measured;
  out[0]=aim.point[0];out[1]=aim.point[1];out[2]=aim.point[2];
  return aim;
}

/** Two confirmed measured corners are the only placement state.
 * The search-height plane never constrains either measured endpoint. */
export class CornerPlacement {
  private selected: MeasuredCorner | null = null;
  private readonly committed:[MeasuredCorner,MeasuredCorner][]=[];
  get first():Point|null { return this.selected?.point??null; }
  private floor: Height = {y: 0, measured: false};
  private nextId = 1;

  aim(map: RoomSnapshot, origin: Point, direction: Point, out: Point): number | null {
    const height = ceilingAt(map, origin, direction, out)?.y;
    return height === undefined ? null : ceilingRay(origin, direction, height, out);
  }

  /** Explicitly pointing at an already confirmed, visible junction reuses
   * that exact corner. No snapping a fresh depth hit to an estimated wall. */
  pickConfirmed(origin:Point,direction:Point):MeasuredCorner|null {
    let best:MeasuredCorner|null=null, distance=.10;
    for(const pair of this.committed)for(const corner of pair){
      const d=rayDistance(corner.point,origin,direction);
      if(d<distance){distance=d;best=corner;}
    }
    return best;
  }

  undo():void { this.committed.pop(); }

  canSelect(corner:MeasuredCorner):boolean {
    return !this.selected||sameWall(this.selected,corner);
  }

  confirm(corner: MeasuredCorner, map: RoomSnapshot, eye: Point): Wall | null {
    if (!this.selected) {
      this.selected = corner.source==='aim'?{...corner,point:[...corner.point]}:corner;
      this.floor = floorAt(map);
      return null;
    }
    if(!this.canSelect(corner))return null;
    const wall=wallFromCorners(this.selected.point,corner.point,this.floor,eye,this.nextId);
    if(wall){
      wall.views=Math.min(this.selected.views,corner.views);
      this.committed.push([this.selected,corner.source==='aim'?{...corner,point:[...corner.point]}:corner]);this.nextId++;this.selected=null;
    }
    return wall;
  }

  preview(corner: MeasuredCorner, eye: Point): Wall | null {
    if(!this.selected||!this.canSelect(corner))return null;
    return wallFromCorners(this.selected.point,corner.point,this.floor,eye,this.nextId,true);
  }

  cancel(): boolean {
    if (!this.selected) return false;
    this.selected = null;
    return true;
  }
}
