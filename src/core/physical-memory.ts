import type { Fixture,Plan } from './plan.js';
import {dist} from './geom2d.js';

type Observation=NonNullable<Fixture['observation']>;
type Walls=NonNullable<Plan['roomMemory']>['walls'];

// A physical comparison after the anchor transform. Independent of wall order,
// endpoint direction and rounding changes in the legacy scan signature.
export function sameLayout(saved:Walls, current:Walls) {
  if (saved.length<3 || current.length<3) return false;
  const remaining=new Set(current);
  let count=0;
  for (const {a,b} of saved) {
    const match=[...remaining].find(w=>
      (dist(a,w.a)<4 && dist(b,w.b)<4)||(dist(a,w.b)<4 && dist(b,w.a)<4));
    if (match) {remaining.delete(match);count++;}
  }
  return count>=3 && count>=.8*Math.max(saved.length,current.length);
}

export function observe(f:Fixture):Observation {
  const {x,y,z,width,depth,height,category}=f;
  return {x,y,z,width,depth,height,category,yaw:f.shape==='box'?f.yaw:0,state:'seen'};
}
export function furniture(f:Fixture) {
  return f.kind==='real' && f.shape==='box' && f.attachment.kind==='floor' && !!f.scanKey;
}

function sizeError(a:Observation,b:Observation){
  const edges=(o:Observation)=>[Math.max(o.width,o.depth),Math.min(o.width,o.depth),o.height];
  const target=edges(b);
  return Math.max(...edges(a).map((n,i)=>Math.abs(n-target[i])/Math.max(12,n,target[i])));
}

function ignored(key:string,f:Fixture) {
  if (key===f.scanKey) return true;
  const a=key.split(':'),b=f.scanKey?.split(':');
  return b?.length===7 && a.length===7 && a[0]===b[0] && a.slice(1).every((v,i)=>Math.abs(+v-Number(b[i+1]))<=2);
}

function merge(saved:Fixture,scan:Fixture):Fixture {
  const old=saved.observation??observe(saved), next=observe(scan);
  // Never replace the editable dimensions or a deliberate correction with a raw scan.
  if (saved.locked || (saved.source==='manual' && !saved.observation && saved.scanKey===scan.scanKey)) return {...saved,scanKey:scan.scanKey,observation:next};
  if (saved.source==='scan') return {...scan,id:saved.id,observation:next};
  const result={...saved,scanKey:scan.scanKey,observation:next};
  if (result.shape!=='box') return result;
  // A box has no distinguishable front. Use the smallest equivalent rotation.
  const angle=next.yaw-old.yaw;
  const turn=Math.atan2(Math.sin(2*angle),Math.cos(2*angle))/2;
  const x=saved.x-old.x,y=saved.y-old.y;
  result.x=next.x+Math.cos(turn)*x-Math.sin(turn)*y;
  result.y=next.y+Math.sin(turn)*x+Math.cos(turn)*y;
  result.yaw+=turn;
  return result;
}

/** Resolve exact observations and stationary objects before looking for moves.
 * Only mutually unique candidates can move. Never bind by array order. */
export function reconcileFurniture(saved:Fixture[],detected:Fixture[],ignoredKeys:string[]):Fixture[] {
  const fresh=detected.filter(f=>!ignoredKeys.some(k=>ignored(k,f)));
  const free=new Set(fresh),pending=new Set(saved),resolved=new Map<Fixture,Fixture>();
  const raw=new Map([...saved,...fresh].map(f=>[f,f.observation??observe(f)]));
  const pass=(eligible:(a:Fixture,b:Fixture)=>boolean)=>{
    const links=new Map<Fixture,Fixture[]>(), counts=new Map<Fixture,number>();
    for (const a of pending) {
      const candidates=[...free].filter(b=>eligible(a,b));
      links.set(a,candidates);
      for (const b of candidates) counts.set(b,(counts.get(b)??0)+1);
    }
    for (const [a,list] of links) if (list.length===1 && counts.get(list[0])===1) {
      pending.delete(a); free.delete(list[0]);resolved.set(a,merge(a,list[0]));
    }
  };
  pass((a,b)=>a.scanKey===b.scanKey);
  pass((a,b)=>{
    const p=raw.get(a)!,q=raw.get(b)!;
    return dist(p,q)<6 && (p.category===q.category || sizeError(p,q)<.08);
  });
  const compatible=(a:Fixture,b:Fixture)=>{
    const p=raw.get(a)!,q=raw.get(b)!;
    return p.category===q.category && sizeError(p,q)<.10;
  };
  pass(compatible);
  const held=new Set<Fixture>();
  for(const a of pending){
    const candidates=[...free].filter(b=>compatible(a,b)||
      (raw.get(a)!.category===b.category && sizeError(raw.get(a)!,raw.get(b)!)<.22));
    candidates.forEach(b=>held.add(b));
    resolved.set(a,{...a,observation:{...raw.get(a)!,state:candidates.length?'ambiguous':'missing'}});
  }
  const output=saved.map(a=>resolved.get(a)!);
  const ids=new Set(output.map(f=>f.id));
  for (const b of free) if (!held.has(b)) {
    let id=b.id;
    for(let n=2;ids.has(id);n++) id=b.id+'-'+n;
    ids.add(id);
    output.push({...b,id,observation:observe(b)});
  }
  return output;
}

// wallFaceTargets samples both faces. A fully observed perimeter typically
// matches only half the model points; require high coverage of the actual scan.
export function uniqueRoomFit(fit:Pick<import('./scanFit.js').FitResult,'rms'|'pairs'|'matched'|'covered'>, alternatives:number){
  return !alternatives && fit.rms<=.035 && fit.pairs>=100 && fit.matched>=.45 && (fit.covered??0)>=.90;
}

// Match the complete horizontal outline, not a cup or a poster near a table.
// Require four different corners and one unique recently observed box.
export function topAttachment(plan:Plan,points:readonly {x:number;y:number;z:number}[]) {
  if (points.length!==4) return;
  const hits=[...plan.fixtures,...(plan.roomMemory?.objects??[])].filter(f=>{
    if (!furniture(f) || f.shape!=='box' || (f.observation && f.observation.state!=='seen')) return false;
    const o=f.observation??f;
    const c=Math.cos(o.yaw),s=Math.sin(o.yaw),corners=new Set<number>();
    for (const p of points) {
      const x=p.x-o.x,y=p.y-o.y,u=c*x+s*y,v=c*y-s*x;
      if (Math.abs(p.z-o.z-o.height)>4 || Math.abs(Math.abs(u)-o.width/2)>Math.min(6,o.width/4) ||
          Math.abs(Math.abs(v)-o.depth/2)>Math.min(6,o.depth/4)) return false;
      corners.add((u>0?1:0)+(v>0?2:0));
    }
    return corners.size===4;
  });
  if(hits.length!==1)return;
  const {id}=hits[0], {x,y,yaw}=hits[0].observation??observe(hits[0]);
  return {id,x,y,yaw};
}
