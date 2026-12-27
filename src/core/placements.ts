import type { AIDetectedObject } from './aiContext.js';
import { obstacles } from './ai-guides.js';
import { boxFootprint } from './fixtures.js';
import { angleOf, dist, distToSegment, dot, norm, perp, polygonArea, scale, sub, wrapAngle, type Vec2 } from './geom2d.js';
import { coveredByHiddenRegion } from './hidden-regions.js';
import type { Plan } from './plan.js';
import { clipHalfPlane, convexOverlap, pointInPolygon, segmentsIntersect } from './poly.js';
import { faceAt, findRoomFaces } from './rooms.js';
import { observedFixture } from './scene-fusion.js';
import { hitsSwing, passageWidth, swingAxes } from './takeoff.js';

const SIDES = ['front', 'right', 'back', 'left'] as const;
type Side = typeof SIDES[number];
type Size = { width: number; depth: number; height: number };
type PlacementRequest = {
  item: Size | { fixtureId: string };
  roomId?: string;
  near?: Vec2;
  at?: Vec2;
  yaw?: number;
  clearanceIn?: number;
  clearanceSide?: Side | 'any' | 'all';
};
type Blocker = { kind: 'wall' | 'fixture' | 'door' | 'scan' | 'room'; id?: string; name: string };
type Obstacle = Blocker & { poly: Vec2[] };
type Conflict = { reason: 'roomBoundary' | 'collision' | 'doorSwing' | 'walkingClearance' | 'hallway'; blocker: Blocker; inches?: number; side?: Side };
type Option = Vec2 & {
  yaw: number;
  fits: boolean;
  walking: { side: Side; clearIn: number; blocker?: Blocker }[];
  blockedBy: Conflict[];
};

const round = (value: number) => Math.floor((value + 1e-8) * 10) / 10;
const blockerOf = ({ kind, id, name }: Blocker): Blocker => ({ kind, id, name });

function insideRoom(foot: Vec2[], floor: Vec2[], holes: Vec2[][]) {
  const onEdge = (p: Vec2, poly: Vec2[]) =>
    poly.some((a, i) => distToSegment(p, a, poly[(i + 1) % poly.length]!) < 1e-6);
  const crosses = (poly: Vec2[]) => foot.some((p, i) => poly.some((q, j) =>
    segmentsIntersect(p, foot[(i + 1) % foot.length]!, q, poly[(j + 1) % poly.length]!)));
  const coversVertex = (poly: Vec2[]) => poly.some(p => pointInPolygon(p, foot) && !onEdge(p, foot));
  return foot.every(p => pointInPolygon(p, floor) || onEdge(p, floor)) &&
    !crosses(floor) && !coversVertex(floor) &&
    !holes.some(hole => crosses(hole) || coversVertex(hole) ||
      foot.some(p => pointInPolygon(p, hole) && !onEdge(p, hole)));
}

function walkingSide(a: Vec2, b: Vec2, side: Side, required: number, nearby: Obstacle[]) {
  const along = norm(sub(b, a)), outward = scale(perp(along), -1);
  let clear = required;
  let blocker: Blocker | undefined;
  for (const item of nearby) {
    const strip = clipHalfPlane(clipHalfPlane(item.poly, a, along), b, scale(along, -1));
    if (strip.length < 3 || Math.abs(polygonArea(strip)) < 1e-6) continue;
    const projection = strip.map(p => dot(sub(p, a), outward));
    if (Math.max(...projection) <= 1e-6) continue;
    const gap = Math.max(0, Math.min(...projection));
    if (gap < clear - 1e-6) {
      clear = gap;
      blocker = blockerOf(item);
    }
  }
  return { side, clearIn: blocker ? round(clear) : required, blocker };
}

/** Candidates are bounded and deterministic. Only the returned positions are checked. */
export function findPlacements(plan: Plan, detected: readonly AIDetectedObject[], request: PlacementRequest) {
  const { item, at, near, roomId, clearanceIn = 36, clearanceSide = 'any' } = request;
  const remembered = plan.roomMemory?.objects ?? [];
  const fixtures = [...plan.fixtures, ...remembered.filter(f => !plan.fixtures.some(p => p.id === f.id))];
  const moving = 'fixtureId' in item ? fixtures.find(f => f.id === item.fixtureId) : undefined;
  const size = 'fixtureId' in item ? moving : item;
  if (!size || (moving && (moving.shape !== 'box' || moving.attachment.kind !== 'floor' || moving.locked || moving.z !== 0)))
    throw Error('Choose an unlocked box that sits on the floor, or supply dimensions for a new item.');
  const faces = findRoomFaces(plan);
  const room = roomId && plan.rooms.find(r => r.id === roomId);
  if (roomId && !room) throw Error('Unknown room ID.');
  const point = at ?? near;
  const face = room ? faceAt(faces, room.seed) : (point && faceAt(faces, point)) ||
    (!at ? faces.reduce<typeof faces[number] | undefined>((best, next) => !best || next.areaSqFt > best.areaSqFt ? next : best, undefined) : undefined);
  if (!face) throw Error(at ? 'Mark a spot inside a room with modeled walls.' : 'Import or outline the room before searching for placements.');
  const namedRoom = room || plan.rooms.find(r => faceAt(faces, r.seed) === face);
  const name = namedRoom?.name ?? 'Selected room';
  const hall = /\b(hall|hallway|passage|corridor)\b/i.test(name);
  const roomBlocker: Blocker = { kind: 'room', id: namedRoom?.id, name };
  const layout = { ...plan, fixtures: fixtures.filter(f => f.id !== moving?.id && !(f.shape === 'box' && f.height < 2)) };

  const scan = detected.flatMap((o, index) => {
    if (o.sameFloorAsViewer === false || o.size[2] < 2 || observedFixture(fixtures, o) ||
        plan.hiddenRegions.some(r => coveredByHiddenRegion(r, o.center, o.size, o.footprint))) return [];
    const [x, y, centerZ] = o.center;
    const z = centerZ - o.size[2] / 2 - (o.floorIn ?? 0);
    return [{ kind: 'scan' as const, id: o.id ?? `scan-${index}`, name: o.label, z,
      top: z + o.size[2], poly: o.footprint ?? boxFootprint({ x, y }, o.size[0], o.size[1], o.yaw ?? 0) }];
  });
  const collision: Obstacle[] = [...obstacles(layout, 0, size.height), ...scan.filter(o => o.z < size.height && o.top > 0)];
  const walk: Obstacle[] = [...obstacles(layout, 2, 72), ...scan.filter(o => o.z < 72 && o.top > 2)];
  // Each swing is computed once and compared only with the proposed item.
  const doors = plan.openings.flatMap(door => {
    const wall = plan.walls.find(w => w.id === door.wallId && !w.demolish);
    if (!wall || door.type !== 'door' || door.sill >= size.height) return [];
    return [{ door, ...swingAxes(plan, wall, door) }];
  });

  const inspect = (p: Vec2, yaw: number): Option => {
    const foot = boxFootprint(p, size.width, size.depth, yaw);
    const blockedBy: Conflict[] = [];
    if (!insideRoom(foot, face.inner, face.holes)) blockedBy.push({ reason: 'roomBoundary', blocker: roomBlocker });
    for (const item of collision) {
      if (convexOverlap(foot, item.poly, .01) &&
          !blockedBy.some(b => b.reason === 'collision' && b.blocker.kind === item.kind && b.blocker.id === item.id))
        blockedBy.push({ reason: 'collision', blocker: blockerOf(item) });
    }
    for (const { door, hinge, closed, open } of doors) {
      if (hitsSwing(foot, hinge, closed, open, door.width))
        blockedBy.push({ reason: 'doorSwing', blocker: { kind: 'door', id: door.id, name: 'Door swing' } });
    }
    const walking = SIDES.map((side, i) => walkingSide(foot[i]!, foot[(i + 1) % 4]!, side, clearanceIn, walk));
    const required = clearanceSide === 'all' ? walking : clearanceSide === 'any'
      ? [walking.reduce((best, side) => side.clearIn > best.clearIn ? side : best)]
      : walking.filter(side => side.side === clearanceSide);
    for (const side of required) {
      if (side.blocker) blockedBy.push({ reason: 'walkingClearance', blocker: side.blocker, inches: side.clearIn, side: side.side });
    }
    const passage = passageWidth(face.inner, foot, hall);
    if (passage < clearanceIn) blockedBy.push({ reason: 'hallway', blocker: roomBlocker, inches: round(passage) });
    return { x: p.x, y: p.y, yaw, fits: !blockedBy.length, walking, blockedBy };
  };

  const lowX = Math.min(...face.inner.map(p => p.x)), highX = Math.max(...face.inner.map(p => p.x));
  const lowY = Math.min(...face.inner.map(p => p.y)), highY = Math.max(...face.inner.map(p => p.y));
  const longest = face.inner.map((p, i) => sub(face.inner[(i + 1) % face.inner.length]!, p))
    .reduce((best, edge) => Math.hypot(edge.x, edge.y) > Math.hypot(best.x, best.y) ? edge : best);
  const preferred = request.yaw ?? (moving?.shape === 'box' ? moving.yaw : angleOf(longest));
  const anchor = point ?? face.center;
  const grid = (low: number, high: number) => {
    if (high < low) return [];
    const count = Math.min(16, Math.ceil((high - low) / 10));
    return Array.from({ length: count + 1 }, (_, i) => count ? low + (high - low) * i / count : low);
  };
  const options: Option[] = [];
  const directional = clearanceSide !== 'any' && clearanceSide !== 'all';
  const turns = request.yaw !== undefined ? 1 : directional ? 4 : size.width === size.depth ? 1 : 2;
  for (let turn = 0; turn < turns; turn++) {
    const yaw = wrapAngle(preferred + turn * Math.PI / 2);
    if (at) {
      options.push(inspect(at, yaw));
      continue;
    }
    const half = boxFootprint({ x: 0, y: 0 }, size.width, size.depth, yaw);
    const dx = Math.max(...half.map(p => p.x)), dy = Math.max(...half.map(p => p.y));
    options.push(inspect(anchor, yaw));
    for (const x of grid(lowX + dx, highX - dx)) {
      for (const y of grid(lowY + dy, highY - dy)) options.push(inspect({ x, y }, yaw));
    }
  }
  options.sort((a, b) => dist(a, anchor) - dist(b, anchor));
  const spread = Math.max(12, Math.min(size.width, size.depth) / 2);
  const fitting: Option[] = [];
  const rejected: Option[] = [];
  const seen = new Set<string>();
  for (const option of options) {
    if (option.fits) {
      if (at || (fitting.length < 3 && fitting.every(p => dist(p, option) >= spread))) fitting.push(option);
    } else {
      const conflict = option.blockedBy[0]!;
      const key = [conflict.reason, conflict.blocker.kind, conflict.blocker.id].join('|');
      if (at || (rejected.length < 3 && !seen.has(key))) rejected.push(option);
      seen.add(key);
    }
  }
  return { room: name, size: { width: size.width, depth: size.depth, height: size.height },
    clearanceIn, clearanceSide, doorSwingsChecked: doors.length, positionsChecked: options.length,
    fitting, rejected, scope: 'Modeled room only. Walking clearance is a straight aisle along the named side, capped at the requested width. An aisle is not a route through the whole room. Unseen objects may be missing.' };
}
