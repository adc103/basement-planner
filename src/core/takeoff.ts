import { generateFraming } from './framing.js';
import { WASTE, finishTotals, floorRegions } from './flooring.js';
import { findRoomFaces, resolveRooms, uniqueRoomFaces, type RoomFace } from './rooms.js';
import { nearestParallelWall, wallEnds, polygonArea, wallLength } from './ops.js';
import { fixtureFootprint } from './fixtures.js';
import { pointInPolygon } from './poly.js';
import { polygonArea as floorArea, add, distToSegment, dot, norm, perp, scale, sub, type Vec2 } from './geom2d.js';
import { wallFootprints, wallPrisms } from './wallGeometry.js';
import type { Opening, Plan, Wall } from './plan.js';

function foundationGap(planned: Wall, existing: Wall, gap: number): boolean {
  return planned.kind === 'new' && existing.kind === 'existing' && gap <= planned.framing.foundationGap + 1;
}

export function isConcreteBacked(plan: Plan, wall: Wall): boolean {
  return wall.kind === 'new' && (wall.againstFoundation ||
    nearestParallelWall(plan, wall.id, (other, gap) => foundationGap(wall, other, gap)) !== null);
}

/** Planning quantities for new wall construction. Existing framing is excluded. */
export function materialTakeoff(plan: Plan, rooms?: ReturnType<typeof resolveRooms>, faces = findRoomFaces(plan)) {
  rooms ??= resolveRooms(plan, faces);
  const planned = plan.walls.filter((wall) => wall.kind === 'new' && !wall.demolish);
  const framing = generateFraming(plan);
  let drywallIn2 = 0;
  for (const wall of planned) {
    const openings = plan.openings.filter((item) => item.wallId === wall.id);
    const cuts = plan.cutouts.filter((item) => item.wallId === wall.id);
    const removed = openings.reduce((sum, item) => sum + item.width * Math.min(item.height, Math.max(0, wall.height - item.sill)), 0)
      + cuts.reduce((sum, item) => sum + Math.abs(polygonArea(item.points)), 0);
    drywallIn2 += (isConcreteBacked(plan, wall) ? 1 : 2) * Math.max(0, wallLength(plan, wall) * wall.height - removed);
  }
  return {
    studs: framing.filter((member) => member.kind === 'stud' || member.kind === 'king' || member.kind === 'jack' || member.kind === 'cripple').length,
    plateFeet: framing.filter((member) => member.kind === 'plate').reduce((sum, member) => sum + member.len / 12, 0),
    drywallSqFt: drywallIn2 / 144,
    drywallSheets: Math.ceil(drywallIn2 * (1 + WASTE) / (144 * 32)),
    flooring: finishTotals(plan.settings.defaultFloorFinish === 'none' ? uniqueRoomFaces(rooms).map(({ room, face }) => ({ name: room.name, finish: room.finish, areaSqFt: face.areaSqFt })) : floorRegions(plan, faces, rooms)),
    narrowHallways: faces.flatMap((face, index) => {
      const clearIn = passageWidth(face.inner);
      if (clearIn >= 36) return [];
      const name = rooms.find(r => r.face?.key === face.key)?.room.name || `Unnamed area ${index + 1}`;
      return [{ name, clearIn }];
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

/** Compare opposing runs in the clear floor outline, including turns in a passage.
 * A fixture only counts along the portion where the runs overlap. */
export function passageWidth(outline: Vec2[], footprint?: Vec2[], explicitHall = false): number {
  const points = mergeCollinearEdges(outline);
  let best = Infinity;
  for (let i = 0; i < points.length; i++) {
    const a = points[i], b = points[(i + 1) % points.length];
    const axis = norm(sub(b, a)), normal = perp(axis);
    const along = (p: Vec2) => dot(sub(p, a), axis);
    const across = (p: Vec2) => dot(sub(p, a), normal);
    for (let j = i + 2; j < points.length; j++) {
      const c = points[j], d = points[(j + 1) % points.length];
      if (dot(axis, norm(sub(d, c))) > -0.9998) continue;
      const lo = Math.max(0, along(d)), hi = Math.min(along(b), along(c));
      if (hi - lo < 1) continue;
      const width = (across(c) + across(d)) / 2;
      if (width <= 0 || (width >= best && !footprint)) continue;
      // A chair in an ordinary room need not leave a corridor on either side.
      // Infer circulation strips up to five feet wide, or use an explicit hall.
      if (footprint && !explicitHall && (width > 60 || hi - lo < width)) continue;
      const middle = add(a, add(scale(axis, (lo + hi) / 2), scale(normal, width / 2)));
      if (!pointInPolygon(middle, outline)) continue;
      if (!footprint) {
        best = width;
        continue;
      }
      if (Math.min(...footprint.map(along)) >= hi || Math.max(...footprint.map(along)) <= lo) continue;
      const near = Math.min(...footprint.map(across)), far = Math.max(...footprint.map(across));
      if (far <= 0 || near >= width) continue;
      best = Math.min(best, Math.max(0, near, width - far));
    }
  }
  return best;
}

/** Clip a convex obstacle to the door's quadrant, then test its closest
 * point to the hinge. A tangent alone doesn't block motion. */
export function hitsSwing(poly: Vec2[], hinge: Vec2, closed: Vec2, open: Vec2, radius: number): boolean {
  let clipped = poly;
  for (const axis of [closed, open]) {
    const next: Vec2[] = [];
    for (let i = 0; i < clipped.length; i++) {
      const a = clipped[i], b = clipped[(i + 1) % clipped.length];
      const u = dot(sub(a, hinge), axis), v = dot(sub(b, hinge), axis);
      if (u >= 0) next.push(a);
      if ((u < 0) !== (v < 0)) next.push(add(a, scale(sub(b, a), u / (u - v))));
    }
    clipped = next;
    if (clipped.length < 3) return false;
  }
  return Math.abs(floorArea(clipped)) > 1e-7 &&
    clipped.some((p, i) => distToSegment(hinge, p, clipped[(i + 1) % clipped.length]) < radius - 1e-7);
}

export function swingAxes(plan: Plan, wall: Wall, door: Opening) {
  const { a, b } = wallEnds(plan, wall);
  const axis = norm(sub(b, a)), sign = door.hinge === 'a' ? 1 : -1;
  const hinge = add(a, scale(axis, door.offset - sign * door.width / 2));
  const closed = scale(axis, sign), open = scale(perp(axis), door.swing === 'left' ? 1 : -1);
  return { hinge, closed, open };
}

export function dragClearanceWarning(plan:Plan,kind:string,id:string):string {
  if(kind==='wall'){
    const wall = plan.walls.find(item => item.id === id);
    const nearest = wall && nearestParallelWall(plan, id, (other, gap) =>
      !foundationGap(wall, other, gap) && !foundationGap(other, wall, gap));
    if(nearest&&nearest.gap<36)return `Tight clearance: ${Math.round(nearest.gap)}" hallway (min 36")`;
  }
  if(kind==='fixture'){
    const fixture=plan.fixtures.find(f=>f.id===id);
    if(fixture?.shape==='box'&&fixture.attachment.kind==='floor'&&fixture.z<36){
      const footprint=fixtureFootprint(plan,fixture);
      const faces = findRoomFaces(plan);
      const rooms = resolveRooms(plan, faces);
      for (const face of faces) {
        if (!pointInPolygon(fixture, face.inner)) continue;
        const explicitHall = rooms.some(r => r.face === face && /\b(hall|hallway|passage|corridor)\b/i.test(r.room.name));
        const clear = passageWidth(face.inner, footprint, explicitHall);
        if(clear<36)return `Tight clearance: ${Math.round(clear)}" hallway (min 36")`;
      }
    }
  }
  let walls: ReturnType<typeof wallFootprints> | undefined;
  for (const door of plan.openings) {
    if (door.type !== 'door' || (kind === 'door' && door.id !== id)) continue;
    const wall = plan.walls.find(w => w.id === door.wallId);
    if (!wall || wall.demolish || !wallLength(plan, wall)) continue;
    const { hinge, closed, open } = swingAxes(plan, wall, door);
    if (kind !== 'wall' || door.wallId === id) {
      for (const f of plan.fixtures) {
        if (f.shape !== 'box' || f.attachment.kind !== 'floor' || f.z >= door.height + door.sill ||
            f.z + f.height <= door.sill || (kind === 'fixture' && f.id !== id)) continue;
        if (hitsSwing(fixtureFootprint(plan, f), hinge, closed, open, door.width)) return 'Door swing blocked';
      }
    }
    if (kind === 'fixture') continue;
    walls ??= wallFootprints(plan);
    for (const w of plan.walls) {
      if (w.id === wall.id || w.demolish || (kind === 'wall' && w.id !== id && door.wallId !== id)) continue;
      const fp = walls.get(w.id);
      if (!fp) continue;
      for (const prism of wallPrisms(fp, w, plan.openings)) {
        if (prism.z0 < door.sill + door.height && prism.z1 > door.sill &&
            hitsSwing(prism.poly, hinge, closed, open, door.width)) return 'Door swing blocked';
      }
    }
  }
  return '';
}
