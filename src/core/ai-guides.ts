import type { Anchor } from './aiSpatial.js';
import type { AISelection } from './aiContext.js';
import type { Plan } from './plan.js';
import { validSubject } from './ai-followup.js';
import { fixtureFootprint, fixtureTop } from './fixtures.js';
import { add, dist, distToSegment, intersectLines, lerp, norm, perp, projectOnSegment, scale, sub, type Vec2 } from './geom2d.js';
import { pointInPolygon } from './poly.js';
import { hitsSwing, swingAxes } from './takeoff.js';
import { footprintPoly, wallFootprints } from './wallGeometry.js';
import { solidAt, wallHoles } from './wallHoles.js';
import { formatLength } from './units.js';

type Target = { kind: string; id: string; guide?: string };
type Obstacle = { kind: 'fixture' | 'wall'; id: string; name: string; poly: Vec2[] };
export type Guide = {
  lines: [Anchor, Anchor][];
  anchor: Anchor;
  label: string;
  warning?: boolean;
  reply?: string;
  blocker?: Obstacle;
};

const at = (p: Vec2, z: number): Anchor => ({ x:p.x, y:p.y, z });

function ruler(a: Anchor, b: Anchor, axis: Vec2): Guide {
  const length = Math.hypot(dist(a,b), b.z-a.z);
  const tick = scale(axis, 1.5);
  const lines: Guide['lines'] = [[a,b]];
  for (const p of [a,b]) lines.push([at(sub(p,tick),p.z), at(add(p,tick),p.z)]);
  return { lines, anchor:at(lerp(a,b,.5),(a.z+b.z)/2), label:formatLength(length,8) };
}

// A single elevation for a horizontal gap, or project the solid portions
// of every vertical band crossed by the full door leaf onto the floor.
function* obstacles(plan: Plan, low: number, high: number, skipWall?: string, skipItem?: string): Generator<Obstacle> {
  const hidden = new Set(plan.hiddenRegions.map(r=>r.fixtureId));
  for (const f of plan.fixtures) {
    if (f.id === skipItem || f.shape === 'point' || f.z > high || fixtureTop(plan,f) <= low ||
        (high > low && f.z === high) || hidden.has(f.id) ||
        (f.shape==='rect' && !plan.walls.some(w=>w.id===f.attachment.wallId && !w.demolish))) continue;
    const poly = fixtureFootprint(plan,f);
    if (poly.length) yield { kind:'fixture', id:f.id, name:f.label || f.category, poly };
  }
  const walls = wallFootprints(plan);
  for (const w of plan.walls) {
    if (w.demolish || w.id === skipWall || w.height <= low) continue;
    const fp = walls.get(w.id);
    if (!fp) continue;
    const holes = wallHoles(plan,w);
    const top = Math.min(high,w.height);
    const cuts = [low,top];
    for (const hole of holes) for (const p of hole) if (p.v > low && p.v < top) cuts.push(p.v);
    cuts.sort((a,b)=>a-b);
    for (let i=1;i<cuts.length;i++) {
      const a=cuts[i-1], b=cuts[i];
      if (high > low && a === b) continue;
      const pad = (b-a)*1e-6;
      const left = solidAt(holes,fp.length,a+pad);
      const right = b === a ? left : solidAt(holes,fp.length,b-pad);
      // Sloped cutout edges vary linearly within a band.
      const spans = left.length === right.length
        ? left.map(([l,r],j)=>[Math.min(l,right[j][0]),Math.max(r,right[j][1])])
        : [...left,...right,...solidAt(holes,fp.length,(a+b)/2)];
      for (const [start,end] of spans) if (end > start) yield {
        kind:'wall', id:w.id, name:w.kind === 'existing' ? 'existing wall' : 'planned wall',
        poly:footprintPoly(fp,start,end),
      };
    }
  }
}

function nearest(plan: Plan, id: string, poly: Vec2[], z: number) {
  let best: { a: Vec2; b: Vec2; gap: number; item: Obstacle } | undefined;
  for (const item of obstacles(plan,z,z,undefined,id)) {
    const other = item.poly;
    const inside = poly.find(p=>pointInPolygon(p,other)) ?? other.find(p=>pointInPolygon(p,poly));
    if (inside) return {a:inside,b:inside,gap:0,item};
    for (let i=0;i<poly.length;i++) for (let j=0;j<other.length;j++) {
      const a=poly[i], b=poly[(i+1)%poly.length], c=other[j], d=other[(j+1)%other.length];
      const p=intersectLines({p:a,d:sub(b,a)},{p:c,d:sub(d,c)});
      if (p && distToSegment(p,a,b)<1e-6 && distToSegment(p,c,d)<1e-6) return {a:p,b:p,gap:0,item};
      const q=projectOnSegment(a,c,d).point, r=projectOnSegment(c,a,b).point;
      if (!best || dist(a,q)<best.gap) best={a,b:q,gap:dist(a,q),item};
      if (dist(c,r)<best.gap) best={a:r,b:c,gap:dist(c,r),item};
    }
  }
  return best;
}

const caution = ' This checks the plan only. Verify the physical space before moving anything.';

export function buildGuide(plan: Plan, target: Target): Guide | undefined {
  const {kind,id,guide} = target;
  if (!guide || !validSubject(plan,target)) return;
  if (kind === 'fixture') {
    const f = plan.fixtures.find(x=>x.id===id)!;
    const poly = fixtureFootprint(plan,f);
    if (poly.length !== 4) return;
    const [a,b,,d] = poly, top=fixtureTop(plan,f);
    const axis = norm(sub(b,a));
    if (guide === 'height') return ruler(at(a,f.z),at(a,top),axis);
    if (guide === 'width') return ruler(at(a,top),at(b,top),perp(axis));
    if (guide === 'depth') return ruler(at(a,top),at(d,top),axis);
    if (guide !== 'clearance') return;
    const z=(f.z+top)/2, hit=nearest(plan,id,poly,z);
    if (!hit) return;
    const g=ruler(at(hit.a,z),at(hit.b,z),hit.gap ? perp(norm(sub(hit.b,hit.a))) : axis);
    g.reply='At '+formatLength(z,8)+' above the floor, the nearest modeled gap is '+g.label+' to the '+hit.item.name+'.'+caution;
    g.label=hit.gap < .001 ? 'No gap' : g.label+' gap';
    if (hit.gap < .001) {
      g.warning=true;
      g.blocker=hit.item;
      g.lines.push([at(hit.a,z-2),at(hit.a,z+2)]);
    }
    return g;
  }
  const door=kind==='door' ? plan.openings.find(o=>o.id===id) : undefined;
  const wall=plan.walls.find(w=>w.id===(door?.wallId ?? id));
  const fp=wall && wallFootprints(plan).get(wall.id);
  if (!wall || !fp || !fp.length) return;
  const {a,b,dir,normal}=fp;
  if (!door) {
    if (guide==='length') return ruler(at(a,wall.height),at(b,wall.height),normal);
    if (guide==='height') return ruler(at(a,0),at(a,wall.height),dir);
    if (guide==='thickness') {
      const mid=lerp(a,b,.5), half=scale(normal,wall.thickness/2);
      return ruler(at(sub(mid,half),wall.height),at(add(mid,half),wall.height),dir);
    }
    return;
  }
  const start=add(a,scale(dir,door.offset-door.width/2)), top=door.sill+door.height;
  if (guide==='height') return ruler(at(start,door.sill),at(start,top),dir);
  if (guide==='width') return ruler(at(start,top),at(add(start,scale(dir,door.width)),top),normal);
  if (guide!=='swing' || door.type!=='door') return;
  const {hinge,closed,open}=swingAxes(plan,wall,door);
  let blocker: Obstacle | undefined;
  for (const item of obstacles(plan,door.sill,top,wall.id)) {
    if (hitsSwing(item.poly,hinge,closed,open,door.width)) { blocker=item; break; }
  }
  const z=door.sill+.6, pivot=at(hinge,z);
  const tip=(angle:number)=>at(add(hinge,scale(add(scale(closed,Math.cos(angle)),scale(open,Math.sin(angle))),door.width)),z);
  let last=tip(0);
  const lines: Guide['lines']=[[pivot,last]];
  for (let i=1;i<=24;i++) {
    const next=tip(i*Math.PI/48);
    lines.push([last,next]);
    last=next;
  }
  lines.push([last,pivot]);
  return {lines,anchor:tip(Math.PI/4),warning:!!blocker,blocker,
    label:blocker ? 'Swing blocked' : formatLength(door.width,8)+' swing',
    reply:(blocker ? 'The door swing hits the '+blocker.name+'.' : 'I found no modeled obstruction in the 90-degree door swing.')+caution};
}

export function explainSpace(plan: Plan, item: AISelection | null, prompt: string) {
  const target=validSubject(plan,item);
  if (!target) return;
  const text=prompt.trim().toLowerCase().replace(/[?!.]+$/, '');
  const swing=target.kind==='door' && /^(?:(?:check|show) (?:the |this |its )?(?:door )?swing|can (?:this door|it) open|is (?:the |this )?door swing blocked|check clearances?)$/.test(text);
  const gap=target.kind==='fixture' && /^(?:check the space around (?:this|it)|(?:check|show) (?:the |its )?clearances?|how much space is around it)$/.test(text);
  if (!swing && !gap) return;
  const guide=swing ? 'swing' as const : 'clearance' as const;
  const g=buildGuide(plan,{...target,guide});
  if (!g?.reply) return;
  return {reply:g.reply,focus:[{...target,guide,label:g.label}]};
}
