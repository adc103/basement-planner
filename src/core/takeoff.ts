import { generateFraming } from './framing.js';
import { WASTE, finishTotals, floorRegions } from './flooring.js';
import { resolveRooms, type RoomFace } from './rooms.js';
import { polygonArea, wallLength } from './ops.js';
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
