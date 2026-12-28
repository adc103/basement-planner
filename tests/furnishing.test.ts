import { describe, expect, it } from 'vitest';
import { produce } from 'immer';
import { fixtureFootprint, objectPreset } from '../src/core/fixtures';
import { matchNearby, setFixtureLook, setMatchingLook } from '../src/core/finishes';
import { findRoomFaces } from '../src/core/rooms';
import { needsEgress, windowSize } from '../src/core/openings';
import { addOpening, addWallBetween, nameNewRooms, placeFixture } from '../src/core/ops';
import { FloorPlacement, spotBeside } from '../src/core/placement';
import { createEmptyPlan, type Plan } from '../src/core/plan';

const preset = (id: string) => objectPreset(id) as Extract<ReturnType<typeof objectPreset>, { shape: 'box' }>;
/** Put one down where a person points, the way the tool does. */
function put(plan: Plan, id: string, x: number, y: number) {
  const p = preset(id), at = new FloorPlacement(plan, p);
  at.aim({ x, y });
  let made = '';
  const next = produce(plan, (d) => {
    made = placeFixture(d, { ...at.size, ...at.pose, z: 0, kind: 'new', shape: 'box', category: p.category, label: p.label, assetId: p.assetId, attachment: { kind: 'floor' } });
    matchNearby(d as Plan, made);
  });
  return { plan: next, id: made, pose: { ...at.pose }, warning: at.warning };
}
const room = () => produce(createEmptyPlan(), (d) => { addWallBetween(d, { x: 0, y: 0 }, { x: 200, y: 0 }, { height: 96, thickness: 4 }); });

describe('furnishing by eye', () => {
  it('closes up a run of cabinets put down a little apart or a little over', () => {
    const a = put(room(), 'base-cabinet', 50, 15), b = put(a.plan, 'base-cabinet', 88.5, 15), c = put(b.plan, 'sink-cabinet', 120, 15);
    expect([b.pose.x - a.pose.x, c.pose.x - b.pose.x]).toEqual([36, 36]);
    expect(c.warning).toBe('');
    // Meant to stand apart: left alone.
    expect(put(a.plan, 'base-cabinet', 94, 15).pose.x).toBe(94);
  });
  it('turns a stool to the island, up to its edge, on any side', () => {
    const island = put(createEmptyPlan(), 'island', 0, 0);
    const near = put(island.plan, 'bar-stool', 10, 22), end = put(island.plan, 'bar-stool', 50, 5);
    expect([near.pose.y, end.pose.x, near.warning, end.warning]).toEqual([27, 45, '', '']);
    expect(Math.abs(near.pose.yaw)).toBeCloseTo(Math.PI);
    expect(put(island.plan, 'bar-stool', 10, 70).pose).toEqual({ x: 10, y: 70, yaw: 0 });
  });
  it('gives the next cabinet the finish of the last, and leaves a different thing alone', () => {
    const a = put(room(), 'base-cabinet', 50, 15);
    const navy = produce(a.plan, (d) => { setFixtureLook(d as Plan, a.id, 'fronts', 'look-navy-paint'); setMatchingLook(d as Plan, 'top', 'look-marble'); });
    const parts = (plan: Plan, id: string) => plan.fixtures.find((f) => f.id === id)!.partMaterials;
    const same = put(navy, 'base-cabinet', 86, 15), sink = put(navy, 'sink-cabinet', 86, 15), couch = put(navy, 'couch', 100, 80);
    expect(parts(same.plan, same.id)).toEqual(parts(navy, a.id));
    expect(Object.values(parts(sink.plan, sink.id) ?? {})).toContain('look-marble');
    expect(parts(couch.plan, couch.id)).toBeUndefined();
    // One across the house is not part of the set.
    const far = put(navy, 'base-cabinet', 400, 300);
    expect(parts(far.plan, far.id)).toBeUndefined();
  });
  it('puts a copy beside a turned item, clear of what is there', () => {
    const plan = produce(createEmptyPlan(), (d) => { placeFixture(d, { x: 0, y: 0, z: 0, yaw: Math.PI / 2, width: 20, depth: 10, height: 30, kind: 'new', shape: 'box', category: 'box', label: '', attachment: { kind: 'floor' } }, 'a'); });
    const at = spotBeside(plan, plan.fixtures[0]!, 6)!;
    expect([Math.round(at.x), Math.round(at.y)]).toEqual([0, 26]);
    expect(fixtureFootprint(plan, plan.fixtures[0]!)).toHaveLength(4);
  });
  it('puts a second nightstand on the other side of the bed', () => {
    const bed = put(room(), 'bed-queen', 100, 44), one = put(bed.plan, 'nightstand', 148, 11);
    const at = spotBeside(one.plan, one.plan.fixtures.find((f) => f.id === one.id)!, 6)!;
    expect([Math.round(at.x), Math.round(at.y)]).toEqual([52, 11]);
  });
  it('says a bedroom has no window to get out of, until it has one', () => {
    let plan = createEmptyPlan();
    const corners: [number, number][] = [[0, 0], [120, 0], [120, 120], [0, 120], [0, 0]];
    for (let i = 1; i < corners.length; i++) plan = produce(plan, (d) => { addWallBetween(d, { x: corners[i - 1]![0], y: corners[i - 1]![1] }, { x: corners[i]![0], y: corners[i]![1] }, { height: 96, thickness: 4 }); });
    const add = (id: string) => produce(plan, (d) => { const { width, height, sill } = windowSize(id); addOpening(d, { wallId: d.walls[0]!.id, type: 'window', offset: 60, width, height, sill }); });
    const warns = (p: Plan, name: string) => needsEgress(p, { name }, findRoomFaces(p)[0]!);
    expect([warns(plan, 'Bedroom 2'), warns(plan, 'Office')]).toEqual([true, false]);
    expect([warns(add('hopper'), 'Bedroom'), warns(add('egress'), 'Bedroom')]).toEqual([true, false]);
  });
  it('keeps the floor and ceiling in both halves of a split room', () => {
    let plan = createEmptyPlan();
    const line = (a: [number, number], b: [number, number]) => { plan = produce(plan, (d) => { const was = plan; addWallBetween(d, { x: a[0], y: a[1] }, { x: b[0], y: b[1] }, { height: 96, thickness: 4 }); nameNewRooms(d, was); }); };
    line([0, 0], [120, 0]); line([120, 0], [120, 120]); line([120, 120], [0, 120]); line([0, 120], [0, 0]);
    plan = produce(plan, (d) => { d.rooms[0]!.ceilingType = 'drop'; d.rooms[0]!.finish = 'carpet'; });
    line([90, 0], [90, 120]);
    expect(plan.rooms.map((r) => [r.ceilingType, r.finish])).toEqual([['drop', 'carpet'], ['drop', 'carpet']]);
    expect(new Set(plan.rooms.map((r) => r.name)).size).toBe(2);
  });
});
