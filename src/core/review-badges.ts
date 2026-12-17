import type { Finish, Plan } from './plan.js';
import type { ProposalReview } from './proposal.js';
import { elementAnchor, type Anchor } from './aiSpatial.js';
import { formatLength } from './units.js';
import { wallLength } from './ops.js';

const FLOOR_DIFF: Record<Finish, string> = {
  none: 'Unfinished floor',
  lvp: 'LVP floor',
  tile: 'Tile floor',
  carpet: 'Carpet floor',
  concrete: 'Concrete floor',
  epoxy: 'Epoxy floor',
};
export function floorDiffLabel(finish: Finish): string {
  return FLOOR_DIFF[finish];
}

export type ReviewTarget = NonNullable<ReturnType<ProposalReview['changeTarget']>>;
type Label = { anchor: Anchor; label: string };
export type ReviewBadge = ReviewTarget & { before: Label; after: Label };

function location(plan: Plan, kind: ReviewTarget['kind'], id: string) {
  if (kind === 'floor') {
    const n = plan.nodes[0];
    return n && {x:n.x, y:n.y, z:0};
  }
  return elementAnchor(plan,kind,id);
}

export function decisionBadge(previous: Plan, next: Plan, base: Plan, target: ReviewTarget, kept: boolean) {
  const {kind,id} = target;
  const anchor = location(next,kind,id) ?? location(previous,kind,id) ?? location(base,kind,id);
  if (!anchor) return;
  const name = kind==='hidden-region' ? 'visibility' : kind==='door' ? 'opening' : kind;
  return {kind,id,anchor,label:(kept ? 'Kept' : 'Dropped')+' · '+name+' change'};
}

/** Snapshot both sides once per edit. A removed item retains its old location,
 * while a moved item always points at the location visible on that side. */
export function reviewBadges(base: Plan, after: Plan, review: ProposalReview): ReviewBadge[] {
  const result: ReviewBadge[] = [];
  function add(kind: ReviewTarget['kind'], ids: Set<string>) {
    for (const id of ids) {
      if (result.length >= 4) return;
      const a = location(base,kind,id), b = location(after,kind,id);
      if (!a && !b) continue;
      const name = kind==='door' ? 'opening' : kind;
      let left = a ? name : 'No '+name;
      let right = a ? b ? 'Changed '+name : 'Removed '+name : 'New '+name;
      if (kind==='wall') {
        const w = base.walls.find(x=>x.id===id), v = after.walls.find(x=>x.id===id);
        const type = (wall: Plan['walls'][number]) => wall.kind==='existing' ? 'Real wall' : 'Planned wall';
        if (w) left = w.demolish ? 'Marked for removal' : type(w);
        if (v?.demolish) right = 'Real wall marked for removal';
        else if (v && (!w || w.kind!==v.kind || w.demolish)) right = type(v);
        else if (w && v) {
          const oldLength = wallLength(base,w), newLength = wallLength(after,v);
          if (w.height!==v.height || w.thickness!==v.thickness) {
            const key = w.height!==v.height ? 'height' : 'thickness';
            left = 'Wall '+key+' '+formatLength(w[key]);
            right = 'Wall '+key+' '+formatLength(v[key]);
          } else if (Math.abs(oldLength-newLength)>.001) {
            left = 'Wall length '+formatLength(oldLength);
            right = 'Wall length '+formatLength(newLength);
          }
        }
      } else if (kind==='fixture') {
        const f=base.fixtures.find(x=>x.id===id), g=after.fixtures.find(x=>x.id===id);
        if (base.hiddenRegions.some(r=>r.fixtureId===id) || after.hiddenRegions.some(r=>r.fixtureId===id)) continue;
        if (f) left=f.label || f.category;
        if (g) right=(f ? 'Updated ' : 'New ')+(g.label || g.category);
        if (f && g && f.width!==g.width) {
          left='Width '+formatLength(f.width);
          right='Width '+formatLength(g.width);
        }
      } else if (kind==='door' || kind==='cutout') {
        const prev = (kind==='door' ? base.openings : base.cutouts).find(x=>x.id===id);
        const next = (kind==='door' ? after.openings : after.cutouts).find(x=>x.id===id);
        if (after.walls.some(w=>w.id===(next ?? prev)?.wallId && w.demolish)) continue;
        if (prev && next && 'width' in prev && 'width' in next && prev.width!==next.width) {
          left='Opening '+formatLength(prev.width);
          right='Opening '+formatLength(next.width);
        }
      } else if (kind==='hidden-region') {
        const label=(after.hiddenRegions.find(x=>x.id===id) ?? base.hiddenRegions.find(x=>x.id===id))!.label;
        left=(a ? 'Hidden ' : 'Visible ')+label;
        right=(b ? 'Hidden ' : 'Visible ')+label;
      } else if (kind==='floor') {
        left=floorDiffLabel(base.settings.defaultFloorFinish);
        right=floorDiffLabel(after.settings.defaultFloorFinish);
        if (left===right) right='Updated floor material';
      } else {
        const old=base.rooms.find(x=>x.id===id), room=after.rooms.find(x=>x.id===id);
        if (old) left=old.name;
        if (room && review.changedCeilings.has(id)) {
          if (old) left=(old.ceilingType ?? base.settings.ceilingType)+' ceiling';
          right=(room.ceilingType ?? after.settings.ceilingType)+' ceiling';
        } else if (room && room.finish!==old?.finish) {
          if (old) left=floorDiffLabel(old.finish);
          right=floorDiffLabel(room.finish);
        } else if (room) right='Updated '+room.name;
      }
      result.push({kind,id,
        before:{anchor:(a ?? b)!,label:('Before · '+left).slice(0,48)},
        after:{anchor:(b ?? a)!,label:('After · '+right).slice(0,48)}});
    }
  }
  add('hidden-region',review.changedHiddenRegions);
  add('fixture',review.changedFixtures);
  add('wall',review.changedWalls);
  add('door',review.changedOpenings);
  add('cutout',review.changedCutouts);
  add('room',review.changedRooms);
  if (review.changedDefaultFloor) add('floor',new Set(['']));
  return result;
}
