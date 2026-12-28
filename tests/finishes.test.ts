import { describe, expect, it } from 'vitest';
import { CEILING_LOOKS, ceilingLook, ceilingTakes, copyCeiling, FLOOR_LOOKS, floorKind, floorLook, libraryLook, ownLooks, setCeilingLook, setFloorLook, setWallLook, turnedLook, WALL_LOOKS, WHOLE_FLOOR } from '../src/core/finishes';
import { boughtFloor, roomFloor } from '../src/core/flooring';
import { CustomMaterialSchema } from '../src/core/materials';
import { createEmptyPlan, parsePlan, RoomSchema, WallSchema } from '../src/core/plan';
import { floorName } from '../src/core/plan2d';

function plan() {
  const p = createEmptyPlan();
  p.rooms = ['a', 'b'].map((id) => RoomSchema.parse({ id, name: id, seed: { x: 0, y: 0 } }));
  p.walls = ['w1', 'w2'].map((id) => WallSchema.parse({ id, a: 'n1', b: 'n2', kind: 'new', thickness: 4.5, height: 96 }));
  return p;
}
const groups = [...FLOOR_LOOKS, ...WALL_LOOKS, ...CEILING_LOOKS.drop];
const all = groups.flatMap((g) => g.looks);

describe('the finish library', () => {
  it('holds valid finishes with unique IDs, at most nine to a tab, and names that fit a button', () => {
    expect(new Set(all.map((l) => l.id)).size).toBe(all.length);
    for (const { id, material } of all) {
      expect(CustomMaterialSchema.parse(material), id).toEqual(material);
      expect(material.name.length, id).toBeLessThanOrEqual(15);
    }
    for (const g of groups) expect(g.looks.length).toBeLessThanOrEqual(9);
  });
  it('gives every kind of floor a real look, so older plans get one too', () => {
    const p = createEmptyPlan();
    for (const finish of ['carpet', 'lvp', 'tile', 'concrete', 'epoxy'] as const)
      expect(floorKind(floorLook(p, { finish })!.material)).toBe(finish);
    expect(floorLook(p, { finish: 'none' })).toBeUndefined();
  });
});

describe('putting finishes on', () => {
  it('keeps only the library finishes the plan uses, and never drops your own', () => {
    const p = plan();
    p.materials.mine = CustomMaterialSchema.parse({ name: 'Mine', pattern: 'solid', baseColor: '#112233' });
    setFloorLook(p, 'a', 'look-oak');
    setFloorLook(p, 'a', 'look-slate');
    expect(Object.keys(p.materials).sort()).toEqual(['look-slate', 'mine']);
    expect(ownLooks(p).map((l) => l.id)).toEqual(['mine']);
    expect(p.rooms[0]).toMatchObject({ finish: 'tile', floorMaterialId: 'look-slate' });
    expect(floorName(p, roomFloor(p.settings, p.rooms[0]))).toBe('Slate');
    expect(p.rooms[1]!.floorMaterialId).toBeUndefined();
    expect(parsePlan(JSON.parse(JSON.stringify(p))).materials['look-slate']?.name).toBe('Slate');
  });
  it('makes rooms follow the whole floor, and removing a room finish goes back to it', () => {
    const p = plan();
    setFloorLook(p, 'a', 'look-slate');
    setFloorLook(p, WHOLE_FLOOR, 'look-oak');
    expect(p.rooms.map((r) => floorName(p, roomFloor(p.settings, r)))).toEqual(['Natural oak', 'Natural oak']);
    setFloorLook(p, 'b', 'look-navy-carpet');
    setFloorLook(p, 'b', null);
    expect(floorName(p, roomFloor(p.settings, p.rooms[1]))).toBe('Natural oak');
  });
  it('counts what a finish is made of when shopping, whatever kind was set before', () => {
    const p = plan();
    p.materials.mine = CustomMaterialSchema.parse({ name: 'Mine', pattern: 'stone', baseColor: '#112233' });
    expect(boughtFloor(p, { finish: 'none', materialId: 'mine' })).toBe('tile');
    expect(boughtFloor(p, { finish: 'lvp' })).toBe('lvp');
  });
  it('finishes one wall or all planned ones, leaves locked and real ones alone, and turns on its own', () => {
    const p = plan();
    p.walls[0]!.paint = 'gray';
    setWallLook(p, 'w1', 'look-shiplap');
    expect(p.walls.map((w) => [w.materialId, w.paint])).toEqual([['look-shiplap', null], [undefined, null]]);
    p.walls[0]!.locked = true;
    p.walls.push({ ...p.walls[1]!, id: 'w3', kind: 'existing' });
    setWallLook(p, null, 'look-navy-paint');
    expect(p.walls.map((w) => w.materialId)).toEqual(['look-shiplap', 'look-navy-paint', undefined]);
    const turned = turnedLook('look-oak');
    expect(libraryLook(turned)?.rotationDeg).toBe(90);
    expect(turnedLook(turned)).toBe('look-oak');
    expect(libraryLook('look-oak')?.rotationDeg).toBe(0);
  });
  it('finishes a ceiling, still shows paint saved before, and drops what a new kind of ceiling cannot have', () => {
    const p = plan();
    p.rooms[0]!.ceilingPaint = 'black';
    expect(ceilingLook(p, p.rooms[0])?.material.name).toBe('Black');
    setCeilingLook(p, 'a', 'look-shiplap');
    expect(p.rooms[0]).toMatchObject({ ceilingMaterialId: 'look-shiplap', ceilingPaint: null });
    expect([ceilingTakes('drywall', turnedLook('look-shiplap')), ceilingTakes('open', 'look-shiplap'), ceilingTakes('drop', 'mine')]).toEqual([true, false, true]);
    setCeilingLook(p, 'a', null);
    expect(ceilingLook(p, p.rooms[0])).toBeUndefined();
    expect(p.materials).toEqual({});
  });
  it('uses one ceiling in every room but locked ones, each at its own height', () => {
    const p = plan();
    p.rooms.push(RoomSchema.parse({ id: 'c', name: 'c', seed: { x: 0, y: 0 }, locked: true }));
    p.rooms[1]!.ceilingHeight = 80;
    p.rooms[1]!.ceilingPaint = 'gray';
    p.rooms[0]!.ceilingType = 'drywall';
    setCeilingLook(p, 'a', 'look-navy-paint');
    copyCeiling(p, 'a', 'drywall');
    expect(p.rooms[1]).toMatchObject({ ceilingType: 'drywall', ceilingHeight: null, ceilingMaterialId: 'look-navy-paint', ceilingPaint: null });
    expect(p.rooms[2]!.ceilingMaterialId).toBeUndefined();
  });
});
