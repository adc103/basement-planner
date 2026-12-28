import { describe, expect, it } from 'vitest';
import { Mesh, type MeshStandardMaterial } from '@iwsdk/core';
import { BUILTIN_MODELS } from '../src/core/builtinModels';
import { FixtureModels } from '../src/plan/fixture-models';
import { applyProposal } from '../src/core/proposal';
import { isPlainModel, baseLook, matchingPart, modelParts, partMaterialId, setFixtureLook, setMatchingLook, shinedLook, shineOf, SHINES, goodsLooks, CEILING_LOOKS, ceilingLook, ceilingTakes, copyCeiling, FLOOR_LOOKS, floorKind, floorLook, libraryLook, ownLooks, setCeilingLook, setFloorLook, setWallLook, turnedLook, WALL_LOOKS, WHOLE_FLOOR } from '../src/core/finishes';
import { boughtFloor, roomFloor } from '../src/core/flooring';
import { CustomMaterialSchema } from '../src/core/materials';
import { createEmptyPlan, FixtureSchema, parsePlan, RoomSchema, WallSchema } from '../src/core/plan';
import { floorName } from '../src/core/plan2d';

function plan() {
  const p = createEmptyPlan();
  p.rooms = ['a', 'b'].map((id) => RoomSchema.parse({ id, name: id, seed: { x: 0, y: 0 } }));
  p.walls = ['w1', 'w2'].map((id) => WallSchema.parse({ id, a: 'n1', b: 'n2', kind: 'new', thickness: 4.5, height: 96 }));
  return p;
}
const groups = [...FLOOR_LOOKS, ...WALL_LOOKS, ...CEILING_LOOKS.drop, goodsLooks(true)[0]!, ...goodsLooks(false).slice(1)];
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

describe('furniture finishes', () => {
  const item = (id: string, assetId: string, more = {}) => FixtureSchema.parse({ id, kind: 'new', shape: 'box', category: assetId, x: 0, y: 0, z: 0, width: 36, depth: 21, height: 42, attachment: { kind: 'floor' }, assetId, ...more });
  it('finishes the parts you would name, a cabinet with its doors, and never the faucet or glass', () => {
    const labels = (id: string) => modelParts(BUILTIN_MODELS[id]).map((p) => p.label);
    expect(labels('vanity')).toEqual(['Top', 'Cabinet', 'Handles']);
    expect(labels('couch')).toEqual(['Body', 'Cushions', 'Legs']);
    expect(labels('shower')).toEqual(['Walls', 'Base']);
    for (const id of Object.keys(BUILTIN_MODELS)) expect(labels(id).length, id).toBeLessThanOrEqual(5);
    expect(modelParts({ kind: 'script', bounds: [1, 1, 1], code: 'x' })).toEqual([]);
  });
  it('finishes one part, spreads a whole finish over the parts when one changes, and cleans up after itself', () => {
    const p = plan();
    p.fixtures = [item('v', 'vanity'), item('c', 'base-cabinet'), item('t', 'couch')];
    setFixtureLook(p, 'v', 'top', 'look-marble');
    expect(p.fixtures[0]!.partMaterials).toEqual({ top: 'look-marble' });
    setFixtureLook(p, 'v', 'body', 'look-navy-paint');
    expect(p.fixtures[0]!.partMaterials).toEqual({ top: 'look-marble', body: 'look-navy-paint', fronts: 'look-navy-paint' });
    setFixtureLook(p, 'v', 'top', null);
    expect(Object.keys(p.materials)).toEqual(['look-navy-paint']);
    // Ask AI gave the whole couch one finish.
    p.materials.mine = CustomMaterialSchema.parse({ name: 'Mine', pattern: 'fabric', baseColor: '#112233' });
    p.fixtures[2]!.materialId = 'mine';
    setFixtureLook(p, 't', 'legs', 'look-brass');
    expect(p.fixtures[2]).toMatchObject({ partMaterials: { body: 'mine', cushions: 'mine', legs: 'look-brass' } });
    expect(p.fixtures[2]!.materialId).toBeUndefined();
    const top = modelParts(BUILTIN_MODELS.vanity).find((x) => x.id === 'body');
    expect(matchingPart(p, p.fixtures[0]!, top)).toBe('Use on all cabinets');
    setMatchingLook(p, 'body', 'look-navy-paint');
    expect(p.fixtures.map((f) => f.partMaterials?.body)).toEqual(['look-navy-paint', 'look-navy-paint', 'mine']);
    expect(parsePlan(JSON.parse(JSON.stringify(p))).fixtures[0]!.partMaterials).toEqual(p.fixtures[0]!.partMaterials);
  });
  it('leaves the fittings of a built-in item alone under a whole finish, not those of your own model', () => {
    const p = plan();
    p.materials.mine = CustomMaterialSchema.parse({ name: 'Mine', pattern: 'solid', baseColor: '#112233' });
    const f = item('v', 'vanity', { materialId: 'mine' });
    expect([partMaterialId(p, f, 'top'), partMaterialId(p, f, 'chrome')]).toEqual(['mine', undefined]);
    p.models = { vanity: BUILTIN_MODELS.vanity! };
    expect(partMaterialId(p, f, 'chrome')).toBe('mine');
  });
  it('keeps turned and shiny apart, and reads the shine back', () => {
    const shiny = shinedLook(turnedLook('look-marble'), 'polished');
    expect(shiny).toBe('look-marble-turned-polished');
    expect(libraryLook(shiny)).toMatchObject({ name: 'Marble', roughness: SHINES.polished, rotationDeg: 90 });
    expect(turnedLook(shiny)).toBe('look-marble-polished');
    expect(baseLook(shiny)).toBe('look-marble');
    for (const shine of ['matte', 'satin', 'polished'] as const) expect(shineOf(libraryLook(shinedLook('look-wood-oak', shine))!)).toBe(shine);
  });
  it('draws each finish on its own mesh at real size, with the rest as designed', () => {
    const p = plan(), models = new FixtureModels();
    p.fixtures = [item('v', 'vanity')];
    models.rebuild(p, null);
    const before = models.boxes.getObjectByName('FixtureModel:v')!.children.length;
    setFixtureLook(p, 'v', 'top', 'look-marble');
    models.rebuild({ ...p }, null);
    const meshes = models.boxes.getObjectByName('FixtureModel:v')!.children as Mesh[];
    expect(meshes.length).toBe(before + 1);
    expect(meshes.filter((m) => (m.material as MeshStandardMaterial).name.startsWith('CustomMaterial:look-marble'))).toHaveLength(1);
    models.dispose();
  });
});

it('keeps the program for furniture parts apart from other materials, wrapped for depth or not', () => {
  const p = plan(), models = new FixtureModels();
  p.fixtures = [FixtureSchema.parse({ id: 'v', kind: 'new', shape: 'box', category: 'shower', x: 0, y: 0, z: 0, width: 48, depth: 36, height: 80, attachment: { kind: 'floor' }, assetId: 'shower' })];
  models.rebuild(p, null);
  const [mesh] = models.boxes.getObjectByName('FixtureModel:v')!.children as Mesh[], material = mesh!.material as MeshStandardMaterial;
  const key = material.customProgramCacheKey(), wrapped = material.clone();
  wrapped.customProgramCacheKey = material.customProgramCacheKey;
  wrapped.onBeforeCompile = () => undefined;
  expect(key).toMatch(/^fixture-parts/);
  expect(wrapped.customProgramCacheKey()).toMatch(/^fixture-parts/);
  expect(wrapped.customProgramCacheKey()).not.toBe(key);
  models.dispose();
});

it('finishes a detailed model by the parts it names, and carries finishes over from the plain one', () => {
  const p = plan();
  p.materials.mine = CustomMaterialSchema.parse({ name: 'Mine', pattern: 'solid', baseColor: '#112233' });
  p.models.real = { kind: 'script', bounds: [36, 21, 42], code: 'x', parts: { top: 'matte', body: 'wood', fronts: 'wood', cushions: 'fabric' } };
  expect(modelParts(p.models.real).map((x) => [x.label, x.cloth])).toEqual([['Top', false], ['Cabinet', false], ['Cushions', true]]);
  p.fixtures = [FixtureSchema.parse({ id: 'v', kind: 'new', shape: 'box', category: 'vanity', x: 0, y: 0, z: 0, width: 36, depth: 21, height: 42, attachment: { kind: 'floor' }, assetId: 'vanity', partMaterials: { top: 'mine', handles: 'mine' } })];
  expect(isPlainModel(p, p.fixtures[0]!)).toBe(true);
  const after = applyProposal(p, { summary: 'Real', changes: [{ kind: 'patchFixture', id: 'v', patch: { assetId: 'real' } }] });
  expect(after.fixtures[0]).toMatchObject({ assetId: 'real', partMaterials: { top: 'mine' } });
  expect(isPlainModel(after, after.fixtures[0]!)).toBe(false);
  const whole = applyProposal(p, { summary: 'One finish', changes: [{ kind: 'patchFixture', id: 'v', patch: { materialId: 'mine' } }] });
  expect(whole.fixtures[0]!.partMaterials).toBeUndefined();
});
