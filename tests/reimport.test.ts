import { describe, expect, it } from 'vitest';
import { addCutout, addOpening, addWallBetween, replaceExistingWalls, setWallRemoved, wallEnds } from '../src/core/ops';
import { createEmptyPlan, type Plan, type Wall } from '../src/core/plan';
import { PlanStore } from '../src/core/store';

type Seg = { a: { x: number; y: number }; b: { x: number; y: number } };
const store = () => new PlanStore(createEmptyPlan());
const scanned = (p: Plan) => p.walls.filter((w) => w.kind === 'existing');
const len = (p: Plan, w: Wall) => {
  const { a, b } = wallEnds(p, w);
  return Math.hypot(b.x - a.x, b.y - a.y);
};
const nodeAt = (p: Plan, id: string) => p.nodes.find((n) => n.id === id)!;

// A 120 x 100 in room as Space Setup reports it.
const room: Seg[] = [
  { a: { x: 0, y: 0 }, b: { x: 120, y: 0 } },
  { a: { x: 120, y: 0 }, b: { x: 120, y: 100 } },
  { a: { x: 120, y: 100 }, b: { x: 0, y: 100 } },
  { a: { x: 0, y: 100 }, b: { x: 0, y: 0 } },
];
// The wall along the smallest y (south).
const southOf = (p: Plan) => [...scanned(p)].sort((u, v) => nodeAt(p, u.a).y + nodeAt(p, u.b).y - nodeAt(p, v.a).y - nodeAt(p, v.b).y)[0]!;

describe('re-importing the same Space Setup room', () => {
  it('leaves a tee 6 in from a corner, and the wall joined there, exactly where they were', () => {
    const s = store();
    s.edit('import', (d) => replaceExistingWalls(d, room, 96));
    let partition = '';
    s.edit('tee', (d) => {
      partition = addWallBetween(d, { x: 6, y: 0 }, { x: 6, y: 60 }, { height: 96, thickness: 4.5 })!;
    });
    const before = JSON.stringify({ nodes: s.plan.nodes, walls: s.plan.walls.map((w) => [w.id, w.a, w.b]) });
    s.edit('again', (d) => replaceExistingWalls(d, room, 96));
    const after = JSON.stringify({ nodes: s.plan.nodes, walls: s.plan.walls.map((w) => [w.id, w.a, w.b]) });
    expect(after).toBe(before);
    const p = s.plan;
    const w = p.walls.find((x) => x.id === partition)!;
    expect(len(p, w)).toBeCloseTo(60, 6);
    expect(p.walls.every((x) => len(p, x) > 1)).toBe(true);
  });

  it('a valid refresh keeps ids and attachments, as one undo step', () => {
    const s = store();
    s.edit('import', (d) => replaceExistingWalls(d, room, 96));
    const south = southOf(s.plan);
    s.edit('door', (d) => addOpening(d, { wallId: south.id, type: 'door', offset: 60, width: 32, height: 80, sill: 0 }));
    const ids = scanned(s.plan).map((w) => w.id).sort();
    const shifted = room.map((r) => ({ a: { x: r.a.x + 0.5, y: r.a.y + 0.5 }, b: { x: r.b.x + 0.5, y: r.b.y + 0.5 } }));
    s.edit('again', (d) => replaceExistingWalls(d, shifted, 96));
    expect(scanned(s.plan).map((w) => w.id).sort()).toEqual(ids);
    expect(s.plan.openings.filter((o) => o.wallId === south.id)).toHaveLength(1);
    expect(nodeAt(s.plan, southOf(s.plan).a).y).toBeCloseTo(0.5, 6);
    s.undo();
    expect(nodeAt(s.plan, southOf(s.plan).a).y).toBeCloseTo(0, 6);
  });
});

describe('a re-import that would break the plan is refused', () => {
  it('a wall re-imported too short for its door: nothing changes, and it says why', () => {
    const s = store();
    const small: Seg[] = [
      { a: { x: 0, y: 0 }, b: { x: 40, y: 0 } },
      { a: { x: 40, y: 0 }, b: { x: 40, y: 80 } },
      { a: { x: 40, y: 80 }, b: { x: 0, y: 80 } },
      { a: { x: 0, y: 80 }, b: { x: 0, y: 0 } },
    ];
    s.edit('import', (d) => replaceExistingWalls(d, small, 96));
    const south = southOf(s.plan);
    s.edit('door', (d) => addOpening(d, { wallId: south.id, type: 'door', offset: 20, width: 32, height: 80, sill: 0 }));
    const before = s.plan;
    // Space Setup now says that wall is 33 in long.
    const shorter = small.map((r) => ({ a: { x: Math.min(r.a.x, 33), y: r.a.y }, b: { x: Math.min(r.b.x, 33), y: r.b.y } }));
    const r = s.edit('again', (d) => replaceExistingWalls(d, shorter, 96));
    expect(r).toBeUndefined();
    expect(s.plan).toBe(before);
    expect(s.blocked.message).toMatch(/too short for its door/);
  });

  it('a scanned corner that moves and leaves a door on a joined planned wall without room', () => {
    const s = store();
    s.edit('import', (d) => replaceExistingWalls(d, room, 96));
    let planned = '';
    s.edit('partition', (d) => {
      // From the east wall's corner region: a planned wall from the south-east corner, 40 in, with a door.
      planned = addWallBetween(d, { x: 120, y: 0 }, { x: 160, y: 0 }, { height: 96, thickness: 4.5 })!;
      addOpening(d, { wallId: planned, type: 'door', offset: 20, width: 32, height: 80, sill: 0 });
    });
    const before = s.plan;
    // The room's east side moves out 6 in: the planned wall would be 34 in, too short for 32 + clearance.
    const wider = room.map((r) => ({ a: { x: r.a.x === 120 ? 126 : r.a.x, y: r.a.y }, b: { x: r.b.x === 120 ? 126 : r.b.x, y: r.b.y } }));
    const r = s.edit('again', (d) => replaceExistingWalls(d, wider, 96));
    expect(r).toBeUndefined();
    expect(s.plan).toBe(before);
    expect(s.blocked.message).toMatch(/door/);
  });

  it('a wall whose scan line moved 9 in sideways is not silently replaced when you edited it', () => {
    const s = store();
    s.edit('import', (d) => replaceExistingWalls(d, room, 96));
    const south = southOf(s.plan);
    s.edit('edits', (d) => {
      addOpening(d, { wallId: south.id, type: 'door', offset: 60, width: 32, height: 80, sill: 0 });
      setWallRemoved(d, south.id, true);
    });
    const before = s.plan;
    const moved = room.map((r) => ({ a: { x: r.a.x, y: r.a.y === 0 ? -9 : r.a.y }, b: { x: r.b.x, y: r.b.y === 0 ? -9 : r.b.y } }));
    const r = s.edit('again', (d) => replaceExistingWalls(d, moved, 96));
    expect(r).toBeUndefined();
    expect(s.plan).toBe(before);
    expect(s.blocked.message).toMatch(/door|removal|marked/);
  });

  it('a moved wall nobody edited is simply replaced', () => {
    const s = store();
    s.edit('import', (d) => replaceExistingWalls(d, room, 96));
    const moved = room.map((r) => ({ a: { x: r.a.x, y: r.a.y === 0 ? -9 : r.a.y }, b: { x: r.b.x, y: r.b.y === 0 ? -9 : r.b.y } }));
    const r = s.edit('again', (d) => replaceExistingWalls(d, moved, 96));
    expect(r).toBe(4);
    expect(scanned(s.plan)).toHaveLength(4);
  });

  it('cut-outs count as edits too', () => {
    const s = store();
    s.edit('import', (d) => replaceExistingWalls(d, room, 96));
    const south = southOf(s.plan);
    s.edit('cut', (d) => addCutout(d, south.id, [{ u: 20, v: 10 }, { u: 50, v: 10 }, { u: 50, v: 40 }]));
    const moved = room.map((r) => ({ a: { x: r.a.x, y: r.a.y === 0 ? -9 : r.a.y }, b: { x: r.b.x, y: r.b.y === 0 ? -9 : r.b.y } }));
    expect(s.edit('again', (d) => replaceExistingWalls(d, moved, 96))).toBeUndefined();
    expect(s.blocked.message).toMatch(/cut-out/);
  });
});

describe('dragging a wall into a door that will not fit', async () => {
  const { slideWallTo } = await import('../src/core/slide');
  it('keeps the last accepted spot, so backing off moves it the right way; one undo step', () => {
    const s = store();
    let side = '';
    let back = '';
    s.edit('walls', (d) => {
      side = addWallBetween(d, { x: 0, y: 0 }, { x: 120, y: 0 }, { height: 96, thickness: 4.5 })!;
      back = addWallBetween(d, { x: 120, y: 0 }, { x: 120, y: 100 }, { height: 96, thickness: 4.5 })!;
      addOpening(d, { wallId: side, type: 'door', offset: 30, width: 32, height: 80, sill: 0 });
    });
    const inward = { x: -1, y: 0 };
    s.begin('Move wall');
    let at = 0;
    at = slideWallTo(s, back, inward, at, 90); // would leave 30 in: refused
    expect(at).toBe(0);
    at = slideWallTo(s, back, inward, at, 70); // backing off to 70 in
    s.end();
    expect(at).toBe(70);
    expect(len(s.plan, s.plan.walls.find((w) => w.id === side)!)).toBeCloseTo(50, 6);
    s.undo();
    expect(len(s.plan, s.plan.walls.find((w) => w.id === side)!)).toBeCloseTo(120, 6);
  });
});
