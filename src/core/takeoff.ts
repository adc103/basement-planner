import { generateFraming } from './framing.js';
import { WASTE, finishTotals, floorRegions } from './flooring.js';
import { resolveRooms, type RoomFace } from './rooms.js';
import { nearestParallelWall, wallEnds, polygonArea, wallLength } from './ops.js';
import type { Vec2 } from './geom2d.js';
import type { Plan } from './plan.js';

/** Planning quantities for new wall construction. Existing framing is excluded. */
export function materialTakeoff(plan: Plan, rooms = resolveRooms(plan), faces?: RoomFace[]) {
  const planned = plan.walls.filter((wall) => wall.kind === 'new' && !wall.demolish);
  const framing = generateFraming(plan);
  let drywallIn2 = 0;
  for (const wall of planned) {
    const openings = plan.openings.filter((item) => item.wallId === wall.id);
    const cuts = plan.cutouts.filter((item) => item.wallId === wall.id);
    const removed = openings.reduce((sum, item) => sum + item.width * Math.min(item.height, Math.max(0, wall.height - item.sill)), 0)
      + cuts.reduce((sum, item) => sum + Math.abs(polygonArea(item.points)), 0);
    drywallIn2 += 2 * Math.max(0, wallLength(plan, wall) * wall.height - removed);
  }
  return {
    studs: framing.filter((member) => member.kind === 'stud' || member.kind === 'king' || member.kind === 'jack' || member.kind === 'cripple').length,
    plateFeet: framing.filter((member) => member.kind === 'plate').reduce((sum, member) => sum + member.len / 12, 0),
    drywallSqFt: drywallIn2 / 144,
    drywallSheets: Math.ceil(drywallIn2 * (1 + WASTE) / (144 * 32)),
    flooring: finishTotals(plan.settings.defaultFloorFinish === 'none' ? rooms.flatMap(({ room, face }) => face ? [{ name: room.name, finish: room.finish, areaSqFt: face.areaSqFt }] : []) : floorRegions(plan, faces, rooms)),
    narrowHallways: rooms.flatMap(({ room, face }) => {
      if (!/\b(?:hall|hallway|corridor)\b/i.test(room.name) || !face) return [];
      const corners = mergeCollinearEdges(face.inner);
      if (corners.length !== 4) return [];
      const [a, b, c, d] = corners;
      if (!a || !b || !c || !d) return [];
      const ab = Math.hypot(b.x - a.x, b.y - a.y);
      const bc = Math.hypot(c.x - b.x, c.y - b.y);
      if (Math.abs(ab - Math.hypot(d.x - c.x, d.y - c.y)) > 1 || Math.abs(bc - Math.hypot(a.x - d.x, a.y - d.y)) > 1) return [];
      if (Math.abs((b.x - a.x) * (c.x - b.x) + (b.y - a.y) * (c.y - b.y)) > 0.02 * ab * bc) return [];
      const clearIn = Math.min(ab, bc);
      return clearIn < 36 ? [{ name: room.name, clearIn }] : [];
    }),
  };
}

function mergeCollinearEdges(poly: Vec2[]): Vec2[] {
  return poly.filter((b, i) => {
    const a = poly[(i + poly.length - 1) % poly.length]!;
    const c = poly[(i + 1) % poly.length]!;
    const ux = b.x - a.x, uy = b.y - a.y;
    const vx = c.x - b.x, vy = c.y - b.y;
    return ux * vx + uy * vy <= 0 || Math.abs(ux * vy - uy * vx) > 0.001 * Math.hypot(ux, uy) * Math.hypot(vx, vy);
  });
}

/** Lightweight, conservative swept-door and narrow parallel-wall checks.
 * Called only when an edited plan changes, never on unchanged drag frames. */
export function dragClearanceWarning(plan:Plan,kind:string,id:string):string {
  if(kind==='wall'){
    const nearest=nearestParallelWall(plan,id);
    if(nearest&&nearest.gap<36)return `Tight clearance: ${Math.round(nearest.gap)}" hallway (min 36")`;
  }
  for(const door of plan.openings){
    if(door.type!=='door'||kind==='door'&&door.id!==id)continue;
    const wall=plan.walls.find(w=>w.id===door.wallId);
    if(!wall||wall.demolish)continue;
    const {a,b}=wallEnds(plan,wall),len=wallLength(plan,wall);
    if(!len)continue;
    const dx=(b.x-a.x)/len,dy=(b.y-a.y)/len,side=door.swing==='left'?1:-1,sign=door.hinge==='a'?1:-1;
    const u=door.offset-sign*door.width/2;
    const hx=a.x+dx*u,hy=a.y+dy*u;
    // Sample the sweep including the fully open and closed leaves.
    for(let j=1;j<=12;j++){
      const angle=j*Math.PI/24;
      for(let k=1;k<=8;k++){
        const distance=door.width*k/8;
        const x=hx+distance*(dx*sign*Math.cos(angle)-dy*side*Math.sin(angle));
        const y=hy+distance*(dy*sign*Math.cos(angle)+dx*side*Math.sin(angle));
        for(const f of plan.fixtures){
          if(f.shape!=='box'||f.attachment.kind!=='floor'||f.z>=door.height||kind==='fixture'&&f.id!==id)continue;
          const c=Math.cos(f.yaw),s=Math.sin(f.yaw),px=x-f.x,py=y-f.y;
          if(Math.abs(px*c+py*s)<f.width/2&&Math.abs(-px*s+py*c)<f.depth/2)return 'Door swing blocked';
        }
        for(const w of plan.walls){
          if(w.id===wall.id||w.demolish||kind==='wall'&&w.id!==id)continue;
          const ends=wallEnds(plan,w),vx=ends.b.x-ends.a.x,vy=ends.b.y-ends.a.y;
          const t=Math.max(0,Math.min(1,((x-ends.a.x)*vx+(y-ends.a.y)*vy)/(vx*vx+vy*vy||1)));
          if(Math.hypot(x-ends.a.x-t*vx,y-ends.a.y-t*vy)<w.thickness/2)return 'Door swing blocked';
        }
      }
    }
  }
  return '';
}
