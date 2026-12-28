import { describe, expect, it } from 'vitest';
import { fixtureMarkers, OBJECT_GROUPS, OBJECT_PRESETS, OBJECT_SLOTS, objectPreset, objectPresetDimensions } from '../src/core/fixtures';
import { createEmptyPlan, parsePlan } from '../src/core/plan';
import { addPin } from '../src/core/ops';
import { PlanStore } from '../src/core/store';
import { OneEuroFilter } from '../src/ui/one-euro';

describe('wrist position filter', () => {
  it('tracks a constant 0.7 m/s vertical motion smoothly at 72 and 90 Hz', () => {
    const run = (hz: number) => {
      const filter = new OneEuroFilter();
      let previous = filter.reset(1.05);
      for (let frame = 1; frame <= hz; frame++) {
        const y = 1.05 + 0.7 * frame / hz;
        const next = filter.update(y, 1 / hz);
        expect(next).toBeGreaterThan(previous);
        expect(next).toBeLessThan(y);
        expect(next - previous).toBeLessThan(0.012);
        previous = next;
      }
      expect(1.75 - previous).toBeLessThan(0.021);
      return previous;
    };
    expect(Math.abs(run(72) - run(90))).toBeLessThan(0.003);
  });

  it('suppresses stationary high-frequency jitter and resumes from a held pose', () => {
    const filter = new OneEuroFilter();
    filter.reset(1.2);
    const delta = 1 / 90;
    let input = 0;
    let output = 0;
    for (let frame = 0; frame < 180; frame++) {
      const jitter = 0.004 * Math.sin(2 * Math.PI * frame / 3);
      const filtered = filter.update(1.2 + jitter, delta) - 1.2;
      input += jitter ** 2;
      output += filtered ** 2;
    }
    expect(Math.sqrt(output / input)).toBeLessThan(0.23);
    filter.reset(1.2);
    for (let frame = 1; frame <= 24; frame++) filter.hold(1.2 + frame / 120);
    const resumed = filter.update(1.4, delta);
    expect(resumed).toBeGreaterThan(1.2);
    expect(resumed).toBeLessThan(1.225);
    expect(filter.reset(0.8)).toBe(0.8);
    expect(filter.update(0.8, delta)).toBe(0.8);
  });
});

describe('object presets', () => {
  const settings = { ...createEmptyPlan().settings, joistHeight: 104, wallHeight: 92 };

  it('fills every tab but yours, each item once, the pin surfaces and elevations, and the two-point soffit', () => {
    for (const group of OBJECT_GROUPS) {
      const count = OBJECT_PRESETS.filter((preset) => preset.group === group).length;
      expect(count, group).toBeLessThanOrEqual(OBJECT_SLOTS);
      expect(count > 0, group).toBe(group !== 'yours');
    }
    expect(new Set(OBJECT_PRESETS.map((preset) => preset.id)).size).toBe(OBJECT_PRESETS.length);
    // Longer names are cut on the button.
    for (const preset of OBJECT_PRESETS) expect(preset.label.length, preset.id).toBeLessThanOrEqual(14);
    expect(objectPreset('outlet')).toMatchObject({ shape: 'point', category: 'outlet', surface: 'wall', elevation: 12 });
    expect(objectPreset('switch')).toMatchObject({ shape: 'point', category: 'switch', surface: 'wall', elevation: 48 });
    expect(objectPreset('light')).toMatchObject({ shape: 'point', category: 'light', surface: 'ceiling', elevation: 'joists' });
    expect(objectPreset('drain')).toMatchObject({ shape: 'point', category: 'drain', surface: 'floor', elevation: 0 });
    expect(objectPreset('pipe')).toMatchObject({ shape: 'point', category: 'pipe', surface: 'floor-or-wall', elevation: 'hit' });
    expect(objectPreset('soffit')).toMatchObject({ shape: 'soffit', category: 'soffit' });
  });

  it('defines the wall and floor fixture dimensions in inches', () => {
    const volumes = OBJECT_PRESETS.flatMap((preset) => (preset.shape === 'rect' || preset.shape === 'box')
      ? [[preset.id, { shape: preset.shape, ...objectPresetDimensions(settings, preset) }]] : []);
    expect(Object.fromEntries(volumes)).toMatchObject({
      panel: { shape: 'rect', width: 16, depth: 1, height: 30 },
      furnace: { shape: 'box', width: 24, depth: 28, height: 60 },
      'water-heater': { shape: 'box', width: 22, depth: 22, height: 60 },
      post: { shape: 'box', width: 6, depth: 6, height: 104 },
      'wall-frame': { shape: 'rect', width: 36, depth: 1, height: 24 },
      couch: { shape: 'box', width: 84, depth: 36, height: 34 },
      table: { shape: 'box', width: 60, depth: 30, height: 30 },
      storage: { shape: 'box', width: 36, depth: 18, height: 36 },
      'custom-box': { shape: 'box', width: 24, depth: 24, height: 24 },
    });
    expect(objectPreset('panel')).toMatchObject({ elevation: 42, category: 'panel' });
    expect(objectPreset('wall-frame')).toMatchObject({ elevation: 'aim', category: 'wall art' });
    const post = objectPreset('post');
    if (post?.shape !== 'box') throw new Error('post');
    expect(objectPresetDimensions({ ...settings, joistHeight: null }, post).height).toBe(92);
  });

  it('keeps mechanical and electrical pins as point fixtures through save and load', () => {
    const types = ['panel', 'furnace', 'water-heater', 'post'] as const;
    const store = new PlanStore(createEmptyPlan());
    const ids: string[] = [];
    store.edit('pins', (d) => types.forEach((type, i) => ids.push(addPin(d, { category: type, x: i * 8, y: 8, z: 30, label: `Existing ${type}` }))));
    const markers = types.map((type, i) => ({ id: ids[i], type, x: i * 8, y: 8, z: 30, note: `Existing ${type}`, wallId: null, locked: false }));
    const plan = parsePlan(JSON.parse(JSON.stringify(store.plan)));
    expect(fixtureMarkers(plan)).toEqual(markers);
    expect(plan.fixtures.map((fixture) => [fixture.shape, fixture.width, fixture.depth, fixture.height]))
      .toEqual(markers.map(() => ['point', 4, 4, 4]));
  });
});
