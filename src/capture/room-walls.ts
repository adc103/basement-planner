import { Vector3, XRPlane, type Entity } from '@iwsdk/core';
import { worldToPlan } from '../core/alignment.js';
import { applyPose } from '../core/scanFit.js';
import type { ScanRow } from '../core/capture.js';
import { wallsFromScan } from '../core/roomScan.js';
import { INCH_M } from '../core/units.js';
import { appContext } from '../app/context.js';
import { captureService } from './capture-service.js';
import { spaceSetupView, collectPlanes } from '../plan/space-setup.js';

/**
 * The real room as the app knows it without anyone tracing: Space Setup's
 * walls and doors (Quest's own room model), and the imported scan's wall
 * points once it is lined up. Plan meters throughout.
 */

export interface RoomSegment {
  label: 'wall' | 'door' | 'window';
  a: { x: number; y: number };
  b: { x: number; y: number };
  /** Bottom and top above the floor, meters. */
  y0: number;
  y1: number;
  /** Measured centerline thickness (meters) for opposing room faces. */
  thickness?:number;
  bothFaces?:boolean;
  /** Actual seen faces for registration; retain the observed extents. */
  faces?:readonly RoomSegment[];
}

const tmp = new Vector3();

function toPlanM(x: number, z: number): { x: number; y: number } {
  const p = worldToPlan(appContext().transform, { x, z });
  return { x: p.x * INCH_M, y: p.y * INCH_M };
}

/** Space Setup walls, doors and windows: each upright plane as a segment along the floor. */
export function spaceSetupSegments(planes: Iterable<Entity>): RoomSegment[] {
  const out: RoomSegment[] = [];
  if (spaceSetupView.hidden) return out;
  const entities=Array.from(planes);
  for (const entity of entities) {
    const raw = (entity.getValue(XRPlane, '_plane' as never) ?? entity.getValue(XRPlane, 'plane' as never)) as unknown as
      | { polygon?: DOMPointReadOnly[]; semanticLabel?: string }
      | undefined;
    // Quest says "door" or "door frame", like the room import expects.
    const label = (raw?.semanticLabel ?? '').toLowerCase().replace(/^(door|window).*/, '$1');
    const obj = entity.object3D;
    if (!raw?.polygon?.length || !obj || (label !== 'wall' && label !== 'door' && label !== 'window')) continue;
    obj.updateMatrixWorld(true);
    let y0 = Infinity;
    let y1 = -Infinity;
    const pts = raw.polygon.map((p) => {
      tmp.set(p.x, p.y, p.z).applyMatrix4(obj.matrixWorld);
      y0 = Math.min(y0, tmp.y);
      y1 = Math.max(y1, tmp.y);
      return toPlanM(tmp.x, tmp.z);
    });
    // Its two farthest corners on the floor plan are its ends.
    let bestD = 0;
    let a = pts[0]!;
    let b = pts[0]!;
    for (const p of pts)
      for (const q of pts) {
        const d = Math.hypot(p.x - q.x, p.y - q.y);
        if (d > bestD) {
          bestD = d;
          a = p;
          b = q;
        }
      }
    if (bestD < 0.2) continue;
    out.push({ label: label as RoomSegment['label'], a, b, y0, y1 });
  }
  // Use the same room-side inference and measured-wall pairing as import.
  const paired=wallsFromScan(collectPlanes(entities),w=>({p:worldToPlan(appContext().transform,{x:w.x,z:w.z}),y:w.y}),appContext().session.store.plan.settings.foundationThickness).walls.filter(w=>w.bothFaces);
  const used=new Set<RoomSegment>();
  const result:RoomSegment[]=[];
  for(const w of paired){
    const a={x:w.a.x*INCH_M,y:w.a.y*INCH_M},b={x:w.b.x*INCH_M,y:w.b.y*INCH_M},thickness=w.thickness!*INCH_M;
    const len=Math.hypot(b.x-a.x,b.y-a.y);if(len<.2)continue;
    const dx=(b.x-a.x)/len,dy=(b.y-a.y)/len;
    const match=out.filter(s=>{
      if(s.label!=='wall'||used.has(s))return false;
      const sl=Math.hypot(s.b.x-s.a.x,s.b.y-s.a.y);if(sl<.2||Math.abs(dx*(s.b.y-s.a.y)-dy*(s.b.x-s.a.x))/sl>.1)return false;
      const midX=(s.a.x+s.b.x)/2-a.x,midY=(s.a.y+s.b.y)/2-a.y;
      const gap=Math.abs(midX*(-dy)+midY*dx),along=midX*dx+midY*dy;
      return Math.abs(gap-thickness/2)<.035&&along>=-sl/2&&along<=len+sl/2;
    });
    if(match.length<2)continue;
    match.forEach(s=>used.add(s));
    result.push({label:'wall',a,b,thickness,bothFaces:true,y0:Math.min(...match.map(s=>s.y0)),y1:Math.max(...match.map(s=>s.y1)),faces:match});
  }
  return [...out.filter(s=>!used.has(s)),...result];
}

/** Points with normals (x, y, nx, ny) every 5 cm along segments, both faces. */
export function segmentPoints(segs: RoomSegment[], step = 0.05): Float32Array {
  const out: number[] = [];
  for (const s of segs.flatMap(s=>s.faces??[s])) {
    const len = Math.hypot(s.b.x - s.a.x, s.b.y - s.a.y);
    const ux = (s.b.x - s.a.x) / len;
    const uy = (s.b.y - s.a.y) / len;
    for (let t = 0; t <= len; t += step) for (const k of [1, -1]) out.push(s.a.x + ux * t, s.a.y + uy * t, -uy * k, ux * k);
  }
  return new Float32Array(out);
}

export interface ScanWalls {
  /** Where the walls run: just under the ceiling when the scan has one, else at waist height. */
  walls: Float32Array;
  /** Everything at each height, to find the openings in them. */
  rows: ScanRow[];
  /** Which way they run, radians on the plan. */
  square: number;
  /** Floor to ceiling, meters, when the scan has a ceiling. */
  height: number | null;
}
let cacheKey = '';
let cache: ScanWalls | null = null;

/** The lined-up scan's walls on the plan (x, y, nx, ny per point), or null without a placed scan. */
export function scanWalls(): ScanWalls | null {
  const c = captureService.current;
  const pose = c?.meta.pose;
  if (!c || !pose) return null;
  const key = `${c.meta.importedAt}:${pose.yaw},${pose.x},${pose.y}`;
  if (key !== cacheKey) {
    cacheKey = key;
    const cs = Math.cos(pose.yaw), sn = Math.sin(pose.yaw);
    const onPlan = (s: Float32Array): Float32Array => {
      const out = new Float32Array(s.length);
      for (let i = 0; i < s.length; i += 4) {
        const [x, y] = applyPose(pose, s[i]!, s[i + 1]!);
        out[i] = x;
        out[i + 1] = y;
        out[i + 2] = cs * s[i + 2]! - sn * s[i + 3]!;
        out[i + 3] = sn * s[i + 2]! + cs * s[i + 3]!;
      }
      return out;
    };
    const flat = (s: Float32Array): Float32Array => {
      const out = new Float32Array(s.length);
      for (let i = 0; i < s.length; i += 2) [out[i], out[i + 1]] = applyPose(pose, s[i]!, s[i + 1]!);
      return out;
    };
    const { wallSlice, upperSlice, rows, sheets } = c.analysis;
    // The sheets a scan is closed with are not walls.
    const real = (s: Float32Array) => s.filter((_, i) => {
      const o = i - (i % 4);
      return !sheets.some(([nx, nz, d]) => Math.abs(nx * s[o]! + nz * s[o + 1]! - d) < 0.03 && Math.abs(nx * s[o + 2]! + nz * s[o + 3]!) > 0.99);
    });
    cache = { walls: onPlan(real(upperSlice ?? wallSlice)), rows: rows.map(({ y, points }) => ({ y, points: flat(points) })), square: c.analysis.wallYaw + pose.yaw,
      height: c.analysis.ceilingY === null ? null : c.analysis.ceilingY - c.analysis.floorY };
  }
  return cache;
}
