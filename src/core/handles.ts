import { wallEnds, cutoutBounds } from './ops.js';
import type { Plan } from './plan.js';

/** Height of grab handles above the floor, inches: about waist height. */
export const HANDLE_HEIGHT_IN = 36;

export type Handle =
  | { kind: 'node'; nodeId: string; x: number; y: number; z: number }
  | { kind: 'wall'; wallId: string; x: number; y: number; z: number }
  | { kind: 'cutout-vertex'; id: string; wallId: string; vertexIndex: number; x: number; y: number; z: number }
  | { kind: 'aperture'; id: string; wallId: string; cutout: boolean; edge: string; x:number;y:number;z:number }
  | { kind: 'door'; openingId: string; wallId: string; x: number; y: number; z: number };

/**
 * The grab handles for a selection (plan inches, z = height): a selected wall
 * gets one at each end (move that corner) and one in the middle (slide the
 * wall); a selected door gets one at its center (slide it along the wall).
 * Nothing else can be dragged, so a stray pinch never moves the plan.
 */
export function handlesFor(plan: Plan, kind: string, id: string): Handle[] {
  if (kind === 'wall') {
    const w = plan.walls.find((x) => x.id === id);
    if (!w) return [];
    const { a, b } = wallEnds(plan, w);
    const z = Math.min(HANDLE_HEIGHT_IN, w.height - 6);
    return [
      { kind: 'node', nodeId: w.a, x: a.x, y: a.y, z },
      { kind: 'node', nodeId: w.b, x: b.x, y: b.y, z },
      { kind: 'wall', wallId: w.id, x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, z },
    ];
  }
  if (kind === 'door' || kind === 'cutout') {
    const o = kind === 'door' ? plan.openings.find(x=>x.id===id) : undefined;
    const c = kind === 'cutout' ? plan.cutouts.find(x=>x.id===id) : undefined;
    const w = plan.walls.find(x=>x.id===(o?.wallId ?? c?.wallId));
    if (!w || (!o && !c)) return [];
    const {a,b} = wallEnds(plan,w);
    const len=Math.hypot(b.x-a.x,b.y-a.y)||1;
    const bounds=c?cutoutBounds(c):{u:o!.offset-o!.width/2,v:o!.sill,width:o!.width,height:o!.height};
    const at=(u:number,z:number,edge:string):Handle=>({kind:'aperture',id,wallId:w.id,cutout:!!c,edge,x:a.x+(b.x-a.x)*u/len,y:a.y+(b.y-a.y)*u/len,z});
    const {u,v,width,height}=bounds;
    const rectangle = c?.points.length === 4 && c.points.every((p, i, points) => {
      const next = points[(i + 1) % points.length]!;
      return (p.u === u || p.u === u + width) && (p.v === v || p.v === v + height) &&
        ((p.u === next.u) !== (p.v === next.v));
    });
    if(c&&!rectangle)return [at(u+width/2,v+height/2,'move'),...c.points.map((p,vertexIndex):Handle=>({kind:'cutout-vertex',id,wallId:w.id,vertexIndex,x:a.x+(b.x-a.x)*p.u/len,y:a.y+(b.y-a.y)*p.u/len,z:p.v}))];
    const result=[at(u,v+height/2,'left'),at(u+width,v+height/2,'right'),at(u+width/2,v+height,'top')];
    if(c||o?.type!=='door') result.push(at(u+width/2,v,'bottom'));
    if(c) result.push(at(u,v,'left-bottom'),at(u+width,v,'right-bottom'),at(u,v+height,'left-top'),at(u+width,v+height,'right-top'));
    result.unshift(at(u+width/2,v+height/2,'move'));
    return result;
  }
  return [];
}

/** Distance between the door's edges and the ends of its wall, inches. */
export function doorClearances(plan: Plan, openingId: string): { fromA: number; fromB: number } | null {
  const o = plan.openings.find((x) => x.id === openingId);
  const w = o && plan.walls.find((x) => x.id === o.wallId);
  if (!o || !w) return null;
  const { a, b } = wallEnds(plan, w);
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  return { fromA: o.offset - o.width / 2, fromB: len - o.offset - o.width / 2 };
}
