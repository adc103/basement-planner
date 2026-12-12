import { describe, expect, it } from 'vitest';
import { IDENTITY, reversedReferenceCorners } from '../src/core/alignment';
import { handlesFor } from '../src/core/handles';
import { addCutout, addOpening, addWallBetween, mergeNode, moveNode, placeDoorBetween, placeFixture, replaceExistingWalls, setJoistHeight, setWallKind, setWallLength, splitWall, upsertRoom } from '../src/core/ops';
import { createEmptyPlan } from '../src/core/plan';
import { roomSummaries } from '../src/core/plan2d';
import { PlanStore } from '../src/core/store';
import { dragClearanceWarning, materialTakeoff } from '../src/core/takeoff';
import { parseLength } from '../src/core/units';

const point = (x: number, y = 0) => ({ x, y });
const face = (u: number, v: number) => ({ u, v });
const props = { height: 96, thickness: 8, kind: 'existing' } as const;
const opening = { type: 'door', width: 30, height: 80 } as const;
const rectangle = [face(80, 10), face(100, 10), face(100, 35), face(80, 35)];

describe('attached wall geometry', () => {
  const setup = () => {
    const store = new PlanStore(createEmptyPlan());
    store.edit('Wall and attachments', draft => {
      const wallId = addWallBetween(draft, point(0), point(160), props)!;
      addOpening(draft, { ...opening, wallId, offset: 50 });
      addCutout(draft, wallId, rectangle);
      placeFixture(draft, { id: 'picture', kind: 'real', shape: 'rect', category: 'picture', label: 'Picture', width: 12, height: 18, depth: 1, x: 120, y: 0, z: 36, attachment: { kind: 'wall', wallId, offset: 120, side: 1 } });
    });
    return store;
  };

  it.each(['move', 'length', 'merge', 'door'] as const)('holds wall attachments in place when the start moves through %s', action => {
    const store = setup();
    const wall = store.plan.walls[0]!;
    const x = action === 'door' ? -12 : -20;
    store.edit(action, draft => {
      if (action === 'move') moveNode(draft, wall.a, point(x));
      if (action === 'length') setWallLength(draft, wall.id, 160 - x, 'b');
      if (action === 'merge') {
        addWallBetween(draft, point(x), point(x, 20), props);
        mergeNode(draft, wall.a, draft.nodes.find(n => n.x === x && n.y === 0)!.id);
      }
      if (action === 'door') expect(placeDoorBetween(draft, point(-10), point(20), { type: 'door', height: 80 })).toHaveProperty('id');
    });
    expect(store.plan.openings[0]!.offset).toBe(50 - x);
    expect(store.plan.cutouts[0]!.points[0]!.u).toBe(80 - x);
    expect(store.plan.fixtures[0]!.attachment).toMatchObject({ offset: 120 - x });
  });

  it('rejects shortening past a fixture or cut-out, splitting through a cut-out, and converting its wall', () => {
    const store = setup();
    const id = store.plan.walls[0]!.id;
    const before = store.plan;
    store.edit('Shorten', draft => setWallLength(draft, id, 115));
    expect(store.blocked.message).toContain('fixture');
    store.edit('Shorten more', draft => setWallLength(draft, id, 90));
    expect(store.blocked.message).toContain('cut-out');
    store.edit('Split', draft => splitWall(draft, id, 90 / 160));
    expect(store.blocked.message).toContain('cut-out');
    store.edit('Planned', draft => setWallKind(draft, id, 'new'));
    expect(store.plan).toBe(before);
  });

  it('applies each shared collinear corner thickness correction once', () => {
    const store = new PlanStore(createEmptyPlan());
    store.edit('Walls', draft => {
      const first = addWallBetween(draft, point(0), point(60), { ...props, thickness: 12 })!;
      const second = addWallBetween(draft, point(60), point(120), { ...props, thickness: 12 })!;
      for (const wall of draft.walls) if (wall.id === first || wall.id === second) wall.thicknessFrom = 'manual';
    });
    store.edit('Refresh', draft => replaceExistingWalls(draft, [{ a: point(0), b: point(120), thickness: 8, seenSide: point(60, 4) }], 96));
    expect(store.plan.nodes.map(node => node.y)).toEqual([-2, -2, -2]);
  });

  it('keeps default-height walls tall enough for their openings', () => {
    const store = new PlanStore(createEmptyPlan());
    store.edit('Wall', draft => {
      const wallId = addWallBetween(draft, point(0), point(100), { height: 96, thickness: 4.5 })!;
      addOpening(draft, { type: 'window', offset: 50, width: 24, height: 42, sill: 35, wallId });
      setJoistHeight(draft, 72);
    });
    expect(store.plan.settings.joistHeight).toBe(72);
    expect(store.plan.walls[0]!.height).toBe(77);
  });

  it('rejects a crossed polygon and uses vertex handles for triangles and nonrectangular quads', () => {
    const store = setup();
    const id = store.plan.walls[0]!.id;
    store.edit('Freehand', draft => {
      expect(addCutout(draft, id, [face(8, 4), face(37, 35), face(9, 30), face(38, 3)])).toBeNull();
      expect(addCutout(draft, id, [face(8, 4), face(29, 4), face(16, 30)])).toBeTruthy();
      expect(addCutout(draft, id, [face(40, 4), face(65, 4), face(67, 30), face(41, 25)])).toBeTruthy();
    });
    expect(store.plan.cutouts.map(c => handlesFor(store.plan, 'cutout', c.id).filter(h => h.kind === 'cutout-vertex').length))
      .toEqual([0, 3, 4]);
  });
});

it('recognizes reversed corners and rejects misplaced inch marks', () => {
  expect(reversedReferenceCorners(IDENTITY, point(0), point(60), { x: 2, z: 0 }, { x: 0, z: 0 })).toBe(true);
  expect(reversedReferenceCorners(IDENTITY, point(0), point(60), { x: 0, z: 0 }, { x: 2, z: 0 })).toBe(false);
  expect(parseLength('4"5')).toBeNull();
  expect(parseLength('4 1/2"')).toBe(4.5);
});

it('counts a cleared floor only once after demolishing a shared partition', () => {
  const store = new PlanStore(createEmptyPlan());
  store.edit('Room', draft => {
    addWallBetween(draft, point(0), point(240), props);
    addWallBetween(draft, point(240), point(240, 120), props);
    addWallBetween(draft, point(240, 120), point(0, 120), props);
    addWallBetween(draft, point(0, 120), point(0), props);
    const id = addWallBetween(draft, point(120), point(120, 120), props)!;
    draft.walls.find(wall => wall.id === id)!.demolish = true;
    upsertRoom(draft, point(60, 40), { name: 'West', finish: 'tile' });
    upsertRoom(draft, point(180, 40), { name: 'East', finish: 'tile' });
  });
  const [room] = roomSummaries(store.plan);
  expect(roomSummaries(store.plan)).toHaveLength(1);
  expect(materialTakeoff(store.plan).flooring[0]!.areaSqFt).toBe(room!.areaSqFt);
});

it('counts one side of foundation-backed walls and ignores their framing gap in clearance', () => {
  const store = new PlanStore(createEmptyPlan());
  let id = '';
  store.edit('Fur out existing wall', draft => {
    addWallBetween(draft, point(0), point(120), props);
    id = addWallBetween(draft, point(0, 7), point(120, 7), { height: 96, thickness: 4 })!;
  });
  expect(dragClearanceWarning(store.plan, 'wall', id)).toBe('');
  expect(materialTakeoff(store.plan).drywallSqFt).toBe(80);
});
