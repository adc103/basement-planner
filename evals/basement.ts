import { addOpening, addWallBetween, placeFixture, setWallKind, upsertRoom } from '../src/core/ops';
import { createEmptyPlan, type Plan } from '../src/core/plan';
import { PlanStore } from '../src/core/store';
import type { AIViewer } from '../src/core/aiContext';

/**
 * The basement every eval case starts from: a 20 x 14 ft real room with a
 * planned 8 ft partition making a 6 ft wide office, a real door into the
 * family room, a couch facing a TV on the east wall and a table in the office.
 * Plan inches; x east, y north.
 */
export function evalBasement() {
  const store = new PlanStore(createEmptyPlan());
  const ids = {} as Record<
    'north' | 'south' | 'east' | 'west' | 'southOffice' | 'northOffice' | 'partition' | 'door' | 'couch' | 'tv' | 'table' | 'family' | 'office',
    string
  >;
  store.edit('eval basement', (d) => {
    const real = { height: 96, thickness: 6 };
    // Each wall segment is its own wall, so the partition splits nothing.
    ids.southOffice = addWallBetween(d, { x: 0, y: 0 }, { x: 72, y: 0 }, real, 'south-office')!;
    ids.south = addWallBetween(d, { x: 72, y: 0 }, { x: 240, y: 0 }, real, 'south')!;
    ids.east = addWallBetween(d, { x: 240, y: 0 }, { x: 240, y: 168 }, real, 'east')!;
    ids.north = addWallBetween(d, { x: 240, y: 168 }, { x: 72, y: 168 }, real, 'north')!;
    ids.northOffice = addWallBetween(d, { x: 72, y: 168 }, { x: 0, y: 168 }, real, 'north-office')!;
    ids.west = addWallBetween(d, { x: 0, y: 168 }, { x: 0, y: 0 }, real, 'west')!;
    for (const w of d.walls) setWallKind(d, w.id, 'existing');
    ids.partition = addWallBetween(d, { x: 72, y: 0 }, { x: 72, y: 168 }, { height: 96, thickness: 4.5 }, 'partition')!;
    // In the family room's south wall, 156 in from the west, swinging into the room.
    ids.door = addOpening(d, { wallId: ids.south, type: 'door', offset: 84, width: 32, height: 80, kind: 'existing' }, true, 'door')!;
    ids.family = upsertRoom(d, { x: 160, y: 84 }, { name: 'Family room', finish: 'carpet' }, undefined, 'family');
    ids.office = upsertRoom(d, { x: 36, y: 84 }, { name: 'Office', finish: 'none' }, undefined, 'office');
    ids.tv = placeFixture(
      d,
      {
        kind: 'real', shape: 'rect', category: 'tv', label: 'TV', x: 0, y: 0, z: 40, width: 55, depth: 2, height: 32,
        attachment: { kind: 'wall', wallId: ids.east, offset: 84, side: 1 },
      },
      'tv',
    );
    ids.couch = placeFixture(
      d,
      {
        kind: 'real', shape: 'box', category: 'couch', label: 'Couch', x: 130, y: 84, z: 0, width: 84, depth: 36,
        height: 34, yaw: -Math.PI / 2, attachment: { kind: 'floor' },
      },
      'couch',
    );
    ids.table = placeFixture(
      d,
      {
        kind: 'new', shape: 'box', category: 'table', label: 'Table', x: 36, y: 120, z: 0, width: 48, depth: 30,
        height: 30, attachment: { kind: 'floor' },
      },
      'table',
    );
  });
  return { plan: store.plan as Plan, ids };
}

/** Standing in the family room near the south wall, facing north. */
export function evalViewer(lookingAt: AIViewer['lookingAt'] = null, roomId: string | null = null): AIViewer {
  return {
    position: [170, 30, 64],
    forward: [0, 1],
    right: [1, 0],
    inFrontPoint: [170, 90],
    facingViewerYaw: -Math.PI / 2,
    awayFromViewerYaw: Math.PI / 2,
    roomId,
    unnamedRoomSeed: null,
    lookingAt,
  };
}
