import { convexHull } from './poly.js';
import { findRoomFaces, resolveRooms, type RoomFace } from './rooms.js';
import { polygonArea } from './geom2d.js';
import type { Finish, Plan, Room } from './plan.js';
import type { RoomSummary } from './plan2d.js';

/** Extra flooring to buy for cuts and mistakes. */
export const WASTE = 0.1;

export interface FinishTotal {
  finish: Finish;
  areaSqFt: number;
  /** Area to buy including waste, rounded up to a whole square foot. */
  buySqFt: number;
}

/** Floor area per finish across named rooms (rooms with no finish are left out). */
export function finishTotals(rooms: RoomSummary[]): FinishTotal[] {
  const by = new Map<Finish, number>();
  for (const r of rooms) {
    if (r.finish === 'none') continue;
    by.set(r.finish, (by.get(r.finish) ?? 0) + r.areaSqFt);
  }
  return [...by.entries()]
    .map(([finish, areaSqFt]) => ({ finish, areaSqFt, buySqFt: Math.ceil(areaSqFt * (1 + WASTE)) }))
    .sort((a, b) => b.areaSqFt - a.areaSqFt);
}

export interface FloorRegion extends RoomSummary {
  materialId?: string;
  outline: { x: number; y: number }[];
  holes: { x: number; y: number }[][];
}

/** The room swatch and the rendered floor share the same fallback rules. */
export function roomFloor(settings: Plan['settings'], room?: Room, sample?: Finish) {
  const finish = sample ?? room?.finish ?? 'none';
  return {
    finish: finish === 'none' ? settings.defaultFloorFinish : finish,
    materialId: (sample === undefined ? room?.floorMaterialId : undefined) ??
      (finish === 'none' ? settings.defaultFloorMaterialId : undefined),
  };
}

/** Assign a finish exactly once per enclosed face. For a wholly open layout,
 * the hull of non-demolished wall endpoints is a conservative preview. */
export function floorRegions(plan: Plan, faces: RoomFace[] = findRoomFaces(plan), assigned = resolveRooms(plan, faces),
    preview?: { roomId: string; finish?: Finish; isolated: boolean }): FloorRegion[] {
  const visibleFaces = preview?.isolated
    ? faces.filter(face => assigned.some(entry => entry.face === face && entry.room.id === preview.roomId))
    : faces;
  const regions = visibleFaces.map((face) => {
    const room = assigned.find((entry) => entry.face === face)?.room;
    return { name: room?.name ?? 'Unnamed room', ...roomFloor(plan.settings, room, room && !room.locked && room.id === preview?.roomId ? preview.finish : undefined),
      outline: face.inner, holes: face.holes, areaSqFt: face.areaSqFt };
  });
  if (!preview?.isolated && !faces.length && (plan.settings.defaultFloorFinish !== 'none' || plan.settings.defaultFloorMaterialId)) {
    const ids = new Set(plan.walls.filter((wall) => !wall.demolish).flatMap((wall) => [wall.a, wall.b]));
    const outline = convexHull(plan.nodes.filter((node) => ids.has(node.id)).map(({ x, y }) => ({ x, y })));
    if (outline.length >= 3) regions.push({ name: 'Estimated floor', finish: plan.settings.defaultFloorFinish,
      materialId:plan.settings.defaultFloorMaterialId, outline, holes: [], areaSqFt: Math.abs(polygonArea(outline)) / 144 });
  }
  return regions;
}

/** Apply the Settings whole-floor choice without replacing protected room finishes. */
export function setWholeFloorFinish(plan: Plan, finish: Finish): void {
  plan.settings.defaultFloorFinish = finish;
  delete plan.settings.defaultFloorMaterialId;
  for (const room of plan.rooms) {
    if (room.locked) continue;
    room.finish = finish;
    delete room.floorMaterialId;
  }
}
