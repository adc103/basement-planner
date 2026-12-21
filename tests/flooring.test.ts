import { describe, expect, it } from 'vitest';
import { createEmptyPlan, RoomSchema } from '../src/core/plan';
import { finishTotals, floorRegions, roomFloor } from '../src/core/flooring';

describe('finishTotals', () => {
  it('sums area per finish, adds 10% waste rounded up, and skips unfinished rooms', () => {
    const totals = finishTotals([
      { name: 'Bedroom', areaSqFt: 120, finish: 'carpet' },
      { name: 'Office', areaSqFt: 95.5, finish: 'carpet' },
      { name: 'Bath', areaSqFt: 40, finish: 'tile' },
      { name: 'Storage', areaSqFt: 60, finish: 'none' },
    ]);
    expect(totals).toEqual([
      { finish: 'carpet', areaSqFt: 215.5, buySqFt: 238 },
      { finish: 'tile', areaSqFt: 40, buySqFt: 44 },
    ]);
  });
});

describe('room floor samples', () => {
  it('restores whole-floor defaults and preserves custom materials until commit', () => {
    const { settings } = createEmptyPlan();
    settings.defaultFloorFinish = 'tile';
    settings.defaultFloorMaterialId = 'house';
    const room = RoomSchema.parse({ id: 'a', name: 'Study', seed: { x: 1, y: 1 }, finish: 'lvp' });
    room.floorMaterialId = 'custom';
    expect(roomFloor(settings, room, 'none')).toEqual({ finish: 'tile', materialId: 'house' });
    expect(roomFloor(settings, room, 'carpet')).toEqual({ finish: 'carpet', materialId: undefined });
    expect(roomFloor(settings, room)).toEqual({ finish: 'lvp', materialId: 'custom' });
  });

  it('samples only the target face, preserves locked rooms and isolates a hidden layer', () => {
    const plan = createEmptyPlan();
    const faces = ['a', 'b'].map(key => ({
      key, nodeIds: [], inner: [], holes: [], outline: [], areaSqFt: 20, center: { x: 0, y: 0 },
    }));
    const assigned = faces.map(face => ({ face, room: RoomSchema.parse({
      id: face.key, name: 'Office', seed: face.center, finish: 'tile', locked: face.key === 'b',
    }) }));
    const preview = { roomId: 'a', finish: 'epoxy' as const, isolated: false };
    const finishes = () => floorRegions(plan, faces, assigned, preview).map(r => r.finish);
    expect(finishes()).toEqual(['epoxy', 'tile']);
    preview.isolated = true;
    expect(finishes()).toEqual(['epoxy']);
    preview.roomId = 'b';
    expect(finishes()).toEqual(['tile']);
    expect(assigned[0].room.finish).toBe('tile');
  });
});
