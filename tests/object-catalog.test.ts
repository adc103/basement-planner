import { describe, expect, it } from 'vitest';
import { BUILTIN_MODELS, PICTURE_MODELS } from '../src/core/builtinModels';
import { OBJECT_PRESETS, objectPreset, objectPresetDimensions, ownPresets, type ObjectPreset } from '../src/core/fixtures';
import { WINDOW_SIZES } from '../src/core/openings';
import { addOpening, placeFixture, swapFixture } from '../src/core/ops';
import { createEmptyPlan, FixtureSchema, WallSchema } from '../src/core/plan';
import { compileFixtureModel, disposeFixtureModel } from '../src/plan/fixture-models';
import { windowBars } from '../src/plan/window-view';
import { modelPicture } from '../src/ui/model-picture';

type Volume = Extract<ObjectPreset, { shape: 'rect' | 'box' }>;
const volume = (id: string) => objectPreset(id) as Volume;
const baked = (id: string) => {
  const model = BUILTIN_MODELS[id] ?? PICTURE_MODELS[id]!;
  const made = compileFixtureModel(model);
  const meshes = [...made.values()].map(({ geometry: g }) => ({
    positions: g.getAttribute('position').array, normals: g.getAttribute('normal').array,
    colors: g.getAttribute('color').array, styles: g.getAttribute('partStyle').array,
  }));
  disposeFixtureModel(made);
  return { model, meshes };
};

describe('built-in items', () => {
  it('has a model or picture for everything you can pick, inside the size it is placed at', () => {
    for (const preset of OBJECT_PRESETS) {
      expect(BUILTIN_MODELS[preset.id] ?? PICTURE_MODELS[preset.id], preset.id).toBeDefined();
      if (!preset.assetId || (preset.shape !== 'box' && preset.shape !== 'rect')) continue;
      const { model, meshes } = baked(preset.assetId), [w, d, h] = model.bounds, { width, depth, height } = preset.dimensions;
      expect([width, depth], preset.id).toEqual([w, d]);
      if (height !== 'joists') expect(height, preset.id).toBe(h);
      let triangles = 0;
      for (const { positions } of meshes) {
        triangles += positions.length / 9;
        for (let i = 0; i < positions.length; i += 3) {
          expect(Math.abs(positions[i]!), preset.id).toBeLessThanOrEqual(w / 2 + 0.06);
          expect(positions[i + 1]!, preset.id).toBeGreaterThanOrEqual(-0.06);
          expect(positions[i + 1]!, preset.id).toBeLessThanOrEqual(h + 0.06);
          expect(Math.abs(positions[i + 2]!), preset.id).toBeLessThanOrEqual(d / 2 + 0.06);
        }
      }
      expect(triangles, preset.id).toBeLessThan(600);
    }
  });

  it('draws a button picture: the item in the middle, clear around it, glass see-through', () => {
    const at = (p: Uint8ClampedArray, w: number, x: number, y: number) => [...p.subarray((y * w + x) * 4, (y * w + x) * 4 + 4)];
    const box = modelPicture(baked('custom-box').meshes, 88, 52);
    expect(at(box, 88, 44, 26)[3]).toBe(255);
    expect(at(box, 88, 1, 1)[3]).toBe(0);
    const top = at(box, 88, 44, 8), side = at(box, 88, 52, 34);
    expect(top[0]).toBeGreaterThan(side[0]! + 15);
    expect(modelPicture([], 4, 4).every((v) => v === 0)).toBe(true);
  });
});

describe('things you made', () => {
  it('lists them newest first under the name you gave, keeps them after the item is gone, and can place one', () => {
    const plan = createEmptyPlan(), model = BUILTIN_MODELS.table!;
    plan.models = { 'oak-bar': model, 'corner_nook': model };
    plan.fixtures = [FixtureSchema.parse({ id: 'f', kind: 'new', shape: 'box', category: 'bar', label: 'Oak bar', x: 0, y: 0, z: 0, width: 60, depth: 30, height: 30, attachment: { kind: 'floor' }, assetId: 'oak-bar' })];
    const list = ownPresets(plan);
    expect(list.map((p) => p.label)).toEqual(['Corner nook', 'Oak bar']);
    expect(list[1]).toMatchObject({ group: 'yours', assetId: 'oak-bar', shape: 'box', dimensions: { width: 60, depth: 30, height: 30 } });
    expect(objectPreset(list[1]!.id)).toBe(list[1]);
    // Another edit keeps the same objects, so what you are placing is not dropped.
    const moved = ownPresets({ ...plan, fixtures: plan.fixtures.map((f) => ({ ...f, x: 9 })) });
    expect(moved[1]).toBe(list[1]);
    expect(ownPresets({ ...plan, fixtures: [] }).map((p) => p.label)).toEqual(['Corner nook', 'Oak bar']);
  });
});

describe('swapping', () => {
  it('puts another item in the same place, turned the same way, without the old finish', () => {
    const plan = createEmptyPlan(), couch = volume('couch');
    const id = placeFixture(plan, { ...objectPresetDimensions(plan.settings, couch), kind: 'new', shape: 'box', category: 'couch', label: 'Couch', assetId: 'couch', materialId: 'x', x: 40, y: 50, z: 0, yaw: 0.5, attachment: { kind: 'floor' } });
    swapFixture(plan, id, volume('bed-queen'));
    expect(plan.fixtures[0]).toMatchObject({ id, label: 'Queen bed', category: 'bed', assetId: 'bed-queen', width: 64, depth: 84, height: 44, x: 40, y: 50, yaw: 0.5 });
    expect(plan.fixtures[0]!.materialId).toBeUndefined();
    swapFixture(plan, id, volume('custom-box'));
    expect(plan.fixtures[0]!.assetId).toBeUndefined();
    expect(() => swapFixture(plan, id, volume('tv'))).toThrow(/goes on a wall/);
  });
});

describe('windows', () => {
  it('fits each size in an 8 ft wall at its own sill, framed inside its hole', () => {
    for (const size of WINDOW_SIZES) {
      const plan = createEmptyPlan();
      plan.nodes = [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 144, y: 0 }];
      plan.walls = [WallSchema.parse({ id: 'w', a: 'a', b: 'b', height: 96, thickness: 4.5 })];
      expect(addOpening(plan, { wallId: 'w', type: 'window', offset: 72, width: size.width, height: size.height, sill: size.sill }), size.id).toBeTruthy();
      expect(plan.openings[0]).toMatchObject({ type: 'window', height: size.height, sill: size.sill });
      for (const { at, size: s } of windowBars(size.width, size.height, 4.5)) {
        expect(Math.abs(at[0]) + s[0] / 2).toBeLessThanOrEqual(size.width / 2 + 1e-9);
        expect(Math.abs(at[1]) + s[1] / 2).toBeLessThanOrEqual(size.height / 2 + 1e-9);
      }
    }
  });
  it('offers an egress size that can meet the model code', () => {
    const { width, height, sill } = WINDOW_SIZES.find((w) => w.id === 'egress')!;
    expect(sill).toBeLessThanOrEqual(44);
    expect(((width - 6) * (height - 6)) / 144).toBeGreaterThan(5.7);
  });
});
