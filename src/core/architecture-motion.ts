import type { Plan, Wall } from './plan.js';

export type ArchitecturalEdit =
  | { kind: 'floor'; x?: number; z?: number; retreat: boolean }
  | { kind: 'rise' | 'remove' | 'finish'; wall: Wall }
  | { kind: 'trace'; wall: Wall; id: string; reverse: boolean; outline: { u: number; v: number }[] };

function extra<T extends {id: string}>(more: T[], less: T[]) {
  if (more.length !== less.length + 1) return;
  const ids = new Set(less.map(x => x.id));
  let found: T | undefined;
  for (const x of more) if (!ids.has(x.id)) {
    if (found) return;
    found = x;
  }
  return found;
}

// Compare committed snapshots in either direction, including undo and redo.
// Decline ambiguous changes such as splitting an existing segment or importing a room.
export function architecturalEdit(a: Plan, b: Plan): ArchitecturalEdit | undefined {
  if (a.createdAt !== b.createdAt) return;
  if (a.walls.length !== b.walls.length) {
    const adding = b.walls.length > a.walls.length;
    const wall = adding ? extra(b.walls, a.walls) : extra(a.walls, b.walls);
    if (wall?.kind !== 'new' || wall.demolish) return;
    const original = new Map(a.walls.map(w => [w.id, w]));
    for (const w of b.walls) {
      const prev = original.get(w.id);
      if (prev && (prev.a !== w.a || prev.b !== w.b)) return;
    }
    return { kind: adding ? 'rise' : 'remove', wall };
  }
  if (a.walls !== b.walls) {
    const prior = new Map(a.walls.map(w => [w.id, w]));
    let result: ArchitecturalEdit | undefined;
    for (const wall of b.walls) {
      const old = prior.get(wall.id);
      if (!old || wall.kind !== old.kind || wall.a !== old.a || wall.b !== old.b) return;
      if (wall.kind === 'existing' && old.demolish !== wall.demolish) {
        if (result) return;
        const p = b.nodes.find(n => n.id === wall.a), q = b.nodes.find(n => n.id === wall.b);
        if (!p || !q) return;
        const u = Math.hypot(q.x - p.x, q.y - p.y), v = wall.height;
        result = { kind: 'trace', wall, id: wall.id, reverse: !wall.demolish,
          outline: [{u:0,v:0},{u,v:0},{u,v},{u:0,v}] };
      } else if (!wall.demolish && (wall.paint !== old.paint || wall.materialId !== old.materialId)) {
        if (result) return;
        result = { kind: 'finish', wall };
      }
    }
    if (result) return result;
  }
  if (a.openings.length !== b.openings.length || a.cutouts.length !== b.cutouts.length) {
    const cut = a.cutouts.length !== b.cutouts.length;
    const reverse = cut ? a.cutouts.length > b.cutouts.length : a.openings.length > b.openings.length;
    const more = reverse ? a : b, less = reverse ? b : a;
    const item = cut ? extra(more.cutouts, less.cutouts) : extra(more.openings, less.openings);
    if (!item || ('kind' in item && item.kind !== 'new')) return;
    const wall = b.walls.find(w => w.id === item.wallId);
    if (!wall || wall.demolish || (cut && wall.kind !== 'existing')) return;
    if ('points' in item) return { kind:'trace', wall, id:item.id, reverse, outline:item.points };
    const l = item.offset - item.width / 2, r = l + item.width, v = item.sill, h = v + item.height;
    return { kind:'trace', wall, id:item.id, reverse,
      outline:[{u:l,v},{u:r,v},{u:r,v:h},{u:l,v:h}] };
  }
  if (a.settings.defaultFloorFinish !== b.settings.defaultFloorFinish ||
      a.settings.defaultFloorMaterialId !== b.settings.defaultFloorMaterialId)
    return {kind:'floor', retreat:b.settings.defaultFloorFinish === 'none' && !b.settings.defaultFloorMaterialId};
  if (a.rooms !== b.rooms) {
    const prior = new Map(a.rooms.map(r => [r.id, r]));
    for (const room of b.rooms) {
      const old = prior.get(room.id);
      if (old && (room.finish !== old.finish || room.floorMaterialId !== old.floorMaterialId))
        return {kind:'floor', x:room.seed.x, z:room.seed.y, retreat:room.finish === 'none' && !room.floorMaterialId};
    }
  }
}

const sides = 8;
const nx = Array.from({length:sides}, (_,i) => Math.cos(i*Math.PI/4));
const nz = Array.from({length:sides}, (_,i) => Math.sin(i*Math.PI/4));

// Intersect each original triangle with a growing octagon (floor) or one
// half-plane (portal). A convex clip adds at most one vertex per plane.
// Carry UV through intersections so the grain never slides or crosses a hole.
export class TriangleSweep {
  private a = new Float32Array(12*5);
  private b = new Float32Array(12*5);
  clip(pos: ArrayLike<number>, uv: ArrayLike<number> | null, at: number,
    x: number, z: number, limit: number, out: Float32Array, tex: Float32Array | null, count: number) {
    let src = this.a, dst = this.b, n = 3;
    for (let i=0; i<3; i++) {
      const j = at+i;
      for (let k=0;k<3;k++) src[5*i+k] = pos[3*j+k];
      src[5*i+3] = uv ? uv[j*2] : 0;
      src[5*i+4] = uv ? uv[j*2+1] : 0;
    }
    for (let plane=0; plane<(uv ? sides : 1); plane++) {
      let m=0, prev=(n-1)*5;
      const dx=nx[plane], dz=nz[plane];
      let d0 = (uv ? (src[prev]-x)*dx+(src[prev+2]-z)*dz : src[prev+1])-limit;
      for (let j=0; j<n*5; j+=5) {
        const d1 = (uv ? (src[j]-x)*dx+(src[j+2]-z)*dz : src[j+1])-limit;
        if ((d0>0)!==(d1>0)) {
          const t=d0/(d0-d1);
          for (let k=0;k<5;k++) dst[m*5+k]=src[prev+k]+(src[j+k]-src[prev+k])*t;
          m++;
        }
        if (d1<=0) {
          for (let k=0;k<5;k++) dst[m*5+k]=src[j+k];
          m++;
        }
        prev=j;
        d0=d1;
      }
      if (m<3) return count;
      n=m;
      const swap=src; src=dst; dst=swap;
    }
    for (let i=1;i<n-1;i++) for (let j=0;j<3;j++) {
      const v = (j===0 ? 0 : i+j-1)*5;
      for (let k=0;k<3;k++) out[count*3+k]=src[v+k];
      if (tex) { tex[count*2]=src[v+3]; tex[count*2+1]=src[v+4]; }
      count++;
    }
    return count;
  }
}
