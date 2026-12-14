import { fixtureMarkers } from '../src/core/fixtures';
import { addMarker } from '../src/core/ops';
import { describe, expect, it } from 'vitest';
import { createEmptyPlan, parsePlan, type Plan } from '../src/core/plan';
import { PlanStore } from '../src/core/store';
import {
  addOpening,
  addWallBetween,
  deleteWall,
  replaceExistingWalls,
  setWallLength,
  wallLength,
} from '../src/core/ops';

const props = { height: 96, thickness: 4.5 };

function store(): PlanStore {
  return new PlanStore(createEmptyPlan());
}

describe('walls', () => {
  it('chains walls through shared nodes', () => {
    const s = store();
    s.edit('w', (d) => {
      addWallBetween(d, { x: 0, y: 0 }, { x: 120, y: 0 }, props);
      addWallBetween(d, { x: 120, y: 0 }, { x: 120, y: 96 }, props);
    });
    expect(s.plan.walls).toHaveLength(2);
    expect(s.plan.nodes).toHaveLength(3);
  });

  it('rejects zero-length and duplicate walls', () => {
    const s = store();
    s.edit('w', (d) => {
      expect(addWallBetween(d, { x: 0, y: 0 }, { x: 0.1, y: 0 }, props)).toBeNull();
      expect(addWallBetween(d, { x: 0, y: 0 }, { x: 10, y: 0 }, props)).not.toBeNull();
      expect(addWallBetween(d, { x: 10, y: 0 }, { x: 0, y: 0 }, props)).toBeNull();
    });
    expect(s.plan.walls).toHaveLength(1);
  });

  it('splits a wall when a new wall starts on it (T junction) and keeps openings on the right half', () => {
    const s = store();
    s.edit('w', (d) => {
      const id = addWallBetween(d, { x: 0, y: 0 }, { x: 200, y: 0 }, props)!;
      addOpening(d, { wallId: id, type: 'door', offset: 150, width: 32, height: 80, sill: 0, hinge: 'a', swing: 'left' });
      addWallBetween(d, { x: 100, y: 0 }, { x: 100, y: 100 }, props);
    });
    expect(s.plan.walls).toHaveLength(3);
    expect(s.plan.nodes).toHaveLength(4);
    const door = s.plan.openings[0];
    const host = s.plan.walls.find((w) => w.id === door.wallId)!;
    expect(wallLength(s.plan, host)).toBeCloseTo(100);
    expect(door.offset).toBeCloseTo(50);
  });

  it('sets an exact length by moving the far end', () => {
    const s = store();
    let id = '';
    s.edit('w', (d) => {
      id = addWallBetween(d, { x: 0, y: 0 }, { x: 97.3, y: 41.1 }, props)!;
    });
    s.edit('len', (d) => setWallLength(d, id, 120));
    const w = s.plan.walls[0];
    expect(wallLength(s.plan, w)).toBeCloseTo(120, 9);
    // direction preserved
    const b = s.plan.nodes.find((n) => n.id === w.b)!;
    expect(Math.atan2(b.y, b.x)).toBeCloseTo(Math.atan2(41.1, 97.3), 9);
  });

  it('deletes walls with their openings and orphan nodes', () => {
    const s = store();
    let id = '';
    s.edit('w', (d) => {
      id = addWallBetween(d, { x: 0, y: 0 }, { x: 120, y: 0 }, props)!;
      addWallBetween(d, { x: 120, y: 0 }, { x: 120, y: 120 }, props);
      addOpening(d, { wallId: id, type: 'opening', offset: 60, width: 36, height: 80, sill: 0, hinge: 'a', swing: 'left' });
    });
    s.edit('del', (d) => deleteWall(d, id));
    expect(s.plan.walls).toHaveLength(1);
    expect(s.plan.openings).toHaveLength(0);
    expect(s.plan.nodes).toHaveLength(2);
  });
});

describe('openings', () => {
  it('clamps an opening inside the wall and rejects overlaps', () => {
    const s = store();
    s.edit('w', (d) => {
      const id = addWallBetween(d, { x: 0, y: 0 }, { x: 100, y: 0 }, props)!;
      const o1 = addOpening(d, { wallId: id, type: 'door', offset: 5, width: 32, height: 80, sill: 0, hinge: 'a', swing: 'left' });
      expect(o1).not.toBeNull();
      const o2 = addOpening(d, { wallId: id, type: 'door', offset: 30, width: 32, height: 80, sill: 0, hinge: 'a', swing: 'left' });
      expect(o2).toBeNull();
    });
    expect(s.plan.openings[0].offset).toBeCloseTo(16 + 1.5);
  });

  it('rejects an opening wider than the wall', () => {
    const s = store();
    s.edit('w', (d) => {
      const id = addWallBetween(d, { x: 0, y: 0 }, { x: 30, y: 0 }, props)!;
      expect(addOpening(d, { wallId: id, type: 'door', offset: 15, width: 32, height: 80, sill: 0, hinge: 'a', swing: 'left' })).toBeNull();
    });
  });

  it('caps opening height below the wall top', () => {
    const s = store();
    s.edit('w', (d) => {
      const id = addWallBetween(d, { x: 0, y: 0 }, { x: 100, y: 0 }, { height: 80, thickness: 4.5 })!;
      addOpening(d, { wallId: id, type: 'door', offset: 50, width: 32, height: 80, sill: 0, hinge: 'a', swing: 'left' });
    });
    expect(s.plan.openings[0].height).toBe(79);
  });
});

describe('existing walls', () => {
  it('replaces the previous import', () => {
    const s = store();
    s.edit('import', (d) =>
      replaceExistingWalls(d, [{ a: { x: 0, y: 0 }, b: { x: 300, y: 0 } }, { a: { x: 300, y: 0 }, b: { x: 300, y: 200 } }], 90),
    );
    s.edit('import', (d) => replaceExistingWalls(d, [{ a: { x: 0, y: 0 }, b: { x: 300, y: 0 } }], 90));
    expect(s.plan.walls).toHaveLength(1);
    expect(s.plan.walls[0].kind).toBe('existing');
    expect(s.plan.walls[0].thickness).toBe(8);
  });
});

describe('store', () => {
  it('undoes and redoes edits', () => {
    const s = store();
    s.edit('a', (d) => addWallBetween(d, { x: 0, y: 0 }, { x: 10, y: 0 }, props));
    s.edit('b', (d) => addWallBetween(d, { x: 10, y: 0 }, { x: 10, y: 10 }, props));
    expect(s.undo()).toBe('b');
    expect(s.plan.walls).toHaveLength(1);
    expect(s.undo()).toBe('a');
    expect(s.plan.walls).toHaveLength(0);
    expect(s.plan.nodes).toHaveLength(0);
    expect(s.undo()).toBeNull();
    s.redo();
    s.redo();
    expect(s.plan.walls).toHaveLength(2);
  });

  it('groups edits into one undo step', () => {
    const s = store();
    s.begin('chain');
    s.edit('a', (d) => addWallBetween(d, { x: 0, y: 0 }, { x: 10, y: 0 }, props));
    s.edit('b', (d) => addWallBetween(d, { x: 10, y: 0 }, { x: 10, y: 10 }, props));
    s.end();
    expect(s.undo()).toBe('chain');
    expect(s.plan.walls).toHaveLength(0);
  });

  it('drops redo history after a new edit', () => {
    const s = store();
    s.edit('a', (d) => addWallBetween(d, { x: 0, y: 0 }, { x: 10, y: 0 }, props));
    s.undo();
    s.edit('b', (d) => addWallBetween(d, { x: 0, y: 0 }, { x: 0, y: 10 }, props));
    expect(s.canRedo).toBe(false);
  });

  it('records an edit that changes exactly one value', () => {
    const s = store();
    s.edit('h', (d) => {
      d.settings.wallHeight = 90;
    });
    s.edit('h2', (d) => {
      d.settings.wallHeight = 91;
    });
    expect(s.plan.settings.wallHeight).toBe(91);
    expect(s.undo()).toBe('h2');
    expect(s.plan.settings.wallHeight).toBe(90);
  });

  it('ignores no-op edits', () => {
    const s = store();
    s.edit('noop', () => {});
    expect(s.canUndo).toBe(false);
  });
});

describe('parsePlan', () => {
  it('round-trips a plan through JSON', () => {
    const s = store();
    s.edit('a', (d) => addWallBetween(d, { x: 0, y: 0 }, { x: 10, y: 0 }, props));
    const again: Plan = parsePlan(JSON.parse(JSON.stringify(s.plan)));
    expect(again).toEqual(s.plan);
  });

  it('rejects other JSON with a readable message', () => {
    expect(() => parsePlan({ hello: 1 })).toThrow(/Not a valid plan file/);
  });

  it('opens only the current format', () => {
    expect(() => parsePlan({ ...createEmptyPlan(), version: 1 })).toThrow(/unsupported Basement Planner format \(1\)/);
    expect(() => parsePlan({ ...createEmptyPlan(), version: 2 })).toThrow(/unsupported Basement Planner format \(2\)/);
    expect(() => parsePlan({ ...createEmptyPlan(), version: 99 })).toThrow(/unsupported Basement Planner format/);
  });

  it('drops dangling walls and openings', () => {
    const p = createEmptyPlan();
    const bad = {
      ...p,
      walls: [{ id: 'w1', a: 'n1', b: 'nX', height: 96, thickness: 4.5 }],
      nodes: [{ id: 'n1', x: 0, y: 0 }],
      openings: [{ id: 'o', wallId: 'w1', type: 'door', offset: 1, width: 1, height: 1 }],
    };
    const out = parsePlan(bad);
    expect(out.walls).toHaveLength(0);
    expect(out.openings).toHaveLength(0);
  });
});

describe('mergeNode', () => {
  it('joins a dragged corner onto another and drops collapsed walls', async () => {
    const { mergeNode, addWallBetween } = await import('../src/core/ops');
    const { createEmptyPlan } = await import('../src/core/plan');
    const { PlanStore } = await import('../src/core/store');
    const store = new PlanStore(createEmptyPlan());
    store.edit('walls', (d) => {
      addWallBetween(d, { x: 0, y: 0 }, { x: 100, y: 0 }, { height: 96, thickness: 4 });
      addWallBetween(d, { x: 100, y: 0 }, { x: 100, y: 100 }, { height: 96, thickness: 4 });
      addWallBetween(d, { x: 0, y: 100 }, { x: 2, y: 2 }, { height: 96, thickness: 4 });
    });
    const at = (x: number, y: number) => store.plan.nodes.find((n) => n.x === x && n.y === y)!.id;
    const from = at(2, 2);
    const into = at(0, 0);
    store.edit('merge', (d) => mergeNode(d, from, into));
    expect(store.plan.walls).toHaveLength(3);
    expect(store.plan.nodes.some((n) => n.id === from)).toBe(false);
    expect(store.plan.walls.filter((w) => w.a === into || w.b === into)).toHaveLength(2);
  });
});

describe('opening edits', () => {
  it('widens a door in place, refuses a width that does not fit, and flips it', async () => {
    const { setOpeningWidth, flipOpening, addWallBetween, addOpening } = await import('../src/core/ops');
    const { createEmptyPlan } = await import('../src/core/plan');
    const { PlanStore } = await import('../src/core/store');
    const store = new PlanStore(createEmptyPlan());
    store.edit('wall', (d) => void addWallBetween(d, { x: 0, y: 0 }, { x: 60, y: 0 }, { height: 96, thickness: 4 }));
    const wallId = store.plan.walls[0].id;
    store.edit('door', (d) => void addOpening(d, { wallId, type: 'door', offset: 30, width: 30, height: 80 }));
    const id = store.plan.openings[0].id;
    expect(store.edit('w', (d) => setOpeningWidth(d, id, 36))).toBe(true);
    expect(store.plan.openings[0].width).toBe(36);
    expect(store.edit('w', (d) => setOpeningWidth(d, id, 70))).toBe(false);
    expect(store.plan.openings[0].width).toBe(36);
    const hinge = store.plan.openings[0].hinge;
    store.edit('flip', (d) => flipOpening(d, id));
    expect(store.plan.openings[0].hinge).not.toBe(hinge);
  });
});

describe('setWallLength keeps a square room square', () => {
  it('slides the next wall when it meets at a right angle', async () => {
    const { addWallBetween, setWallLength, wallEnds } = await import('../src/core/ops');
    const { createEmptyPlan } = await import('../src/core/plan');
    const { PlanStore } = await import('../src/core/store');
    const s = new PlanStore(createEmptyPlan());
    let front = '';
    s.edit('room', (d) => {
      const o = { height: 96, thickness: 4.5 };
      front = addWallBetween(d, { x: 0, y: 0 }, { x: 118, y: 0 }, o)!;
      addWallBetween(d, { x: 118, y: 0 }, { x: 118, y: 95 }, o);
      addWallBetween(d, { x: 118, y: 95 }, { x: 0, y: 95 }, o);
      addWallBetween(d, { x: 0, y: 95 }, { x: 0, y: 0 }, o);
    });
    s.edit('len', (d) => void setWallLength(d, front, 120));
    for (const w of s.plan.walls) {
      const { a, b } = wallEnds(s.plan, w);
      // Every wall still axis-aligned.
      expect(Math.min(Math.abs(a.x - b.x), Math.abs(a.y - b.y))).toBeCloseTo(0);
    }
    const f = s.plan.walls.find((w) => w.id === front)!;
    const { a, b } = wallEnds(s.plan, f);
    expect(Math.hypot(b.x - a.x, b.y - a.y)).toBeCloseTo(120);
  });
});

describe('clear span between real walls', () => {
  it('a wall that runs into two real walls reads face to face', async () => {
    const { clearSpan, wallClearLength, addWallBetween: add } = await import('../src/core/ops');
    const { createEmptyPlan } = await import('../src/core/plan');
    const { PlanStore } = await import('../src/core/store');
    const s = new PlanStore(createEmptyPlan());
    let id = '';
    s.edit('w', (d) => {
      add(d, { x: -100, y: -100 }, { x: -100, y: 100 }, { height: 96, thickness: 8, kind: 'existing' });
      add(d, { x: 100, y: -100 }, { x: 100, y: 100 }, { height: 96, thickness: 8, kind: 'existing' });
      id = add(d, { x: -100, y: 0 }, { x: 100, y: 0 }, { height: 96, thickness: 4.5 })!;
    });
    const w = s.plan.walls.find((x) => x.id === id)!;
    expect(wallClearLength(s.plan, w)).toBeCloseTo(192, 5); // 200 centre to centre, less 4 at each end
    // A free end takes nothing off.
    expect(clearSpan(s.plan, { x: -100, y: 50 }, { x: 0, y: 50 })).toBeCloseTo(96, 5);
    // Running along a real wall takes nothing off either.
    expect(clearSpan(s.plan, { x: 100, y: -50 }, { x: 100, y: 50 })).toBeCloseTo(100, 5);
  });
});

describe('doors stay valid when walls change', () => {
  async function setup() {
    const ops = await import('../src/core/ops');
    const { createEmptyPlan } = await import('../src/core/plan');
    const { PlanStore } = await import('../src/core/store');
    const s = new PlanStore(createEmptyPlan());
    return { ops, s };
  }
  const doorsOn = (s: { plan: { openings: { wallId: string; offset: number; width: number }[] } }, id: string) =>
    s.plan.openings.filter((o) => o.wallId === id).sort((a, b) => a.offset - b.offset);

  it('shortening a wall slides its doors apart instead of overlapping them', async () => {
    const { ops, s } = await setup();
    let id = '';
    s.edit('w', (d) => {
      id = ops.addWallBetween(d, { x: 0, y: 0 }, { x: 120, y: 0 }, { height: 96, thickness: 4.5 })!;
      ops.addOpening(d, { wallId: id, type: 'door', offset: 30, width: 32, height: 80, sill: 0 });
      ops.addOpening(d, { wallId: id, type: 'door', offset: 90, width: 32, height: 80, sill: 0 });
    });
    s.edit('len', (d) => ops.setWallLength(d, id, 80));
    const [a, b] = doorsOn(s, id);
    expect(b!.offset - a!.offset).toBeGreaterThanOrEqual(33 - 1e-6); // 32 in apart on centre at least + gap
    expect(b!.offset + 16).toBeLessThanOrEqual(80 - 1.5 + 1e-6);
  });

  it('a wall too short for its doors is refused, and nothing changes', async () => {
    const { ops, s } = await setup();
    let id = '';
    s.edit('w', (d) => {
      id = ops.addWallBetween(d, { x: 0, y: 0 }, { x: 120, y: 0 }, { height: 96, thickness: 4.5 })!;
      ops.addOpening(d, { wallId: id, type: 'door', offset: 30, width: 32, height: 80, sill: 0 });
      ops.addOpening(d, { wallId: id, type: 'door', offset: 90, width: 32, height: 80, sill: 0 });
    });
    const before = s.plan;
    s.edit('len', (d) => ops.setWallLength(d, id, 50));
    expect(s.plan).toBe(before);
    expect(s.blocked.count).toBe(1);
    expect(s.blocked.message).toMatch(/too short for its 2 openings/);
  });

  it('sliding a connected wall keeps a door on the wall it shortens', async () => {
    const { ops, s } = await setup();
    let side = '';
    let back = '';
    s.edit('w', (d) => {
      ops.addWallBetween(d, { x: 0, y: 0 }, { x: 0, y: 120 }, { height: 96, thickness: 4.5 });
      side = ops.addWallBetween(d, { x: 0, y: 0 }, { x: 120, y: 0 }, { height: 96, thickness: 4.5 })!;
      back = ops.addWallBetween(d, { x: 120, y: 0 }, { x: 120, y: 120 }, { height: 96, thickness: 4.5 })!;
      ops.addOpening(d, { wallId: side, type: 'door', offset: 90, width: 32, height: 80, sill: 0 });
    });
    s.edit('slide', (d) => ops.moveWall(d, back, { x: -80, y: 0 })); // side wall now 40 in
    const [door] = doorsOn(s, side);
    expect(door!.offset + 16).toBeLessThanOrEqual(40 - 1.5 + 1e-6);
    expect(door!.offset - 16).toBeGreaterThanOrEqual(1.5 - 1e-6);
  });

  it('a new wall cannot T into a doorway', async () => {
    const { ops, s } = await setup();
    let id = '';
    s.edit('w', (d) => {
      id = ops.addWallBetween(d, { x: 0, y: 0 }, { x: 120, y: 0 }, { height: 96, thickness: 4.5 })!;
      ops.addOpening(d, { wallId: id, type: 'door', offset: 60, width: 32, height: 80, sill: 0 });
    });
    const r = s.edit('t', (d) => ops.addWallBetween(d, { x: 60, y: 0 }, { x: 60, y: 80 }, { height: 96, thickness: 4.5 }));
    expect(r).toBeUndefined();
    expect(s.plan.walls.length).toBe(1);
    expect(s.blocked.message).toMatch(/door opening/);
    // Beside the door it joins fine.
    const ok = s.edit('t2', (d) => ops.addWallBetween(d, { x: 100, y: 0 }, { x: 100, y: 80 }, { height: 96, thickness: 4.5 }));
    expect(ok).toBeTruthy();
  });

  it('a corner drag never deletes a door', async () => {
    const { ops, s } = await setup();
    let id = '';
    s.edit('w', (d) => {
      id = ops.addWallBetween(d, { x: 0, y: 0 }, { x: 120, y: 0 }, { height: 96, thickness: 4.5 })!;
      ops.addOpening(d, { wallId: id, type: 'door', offset: 60, width: 32, height: 80, sill: 0 });
    });
    const end = s.plan.walls[0]!.b;
    s.edit('drag', (d) => ops.moveNode(d, end, { x: 20, y: 0 }));
    expect(s.plan.openings.length).toBe(1);
    expect(s.blocked.count).toBe(1);
  });
});

describe('importing the same room again', () => {
  const room = [
    { a: { x: 0, y: 0 }, b: { x: 200, y: 0 } },
    { a: { x: 200, y: 0 }, b: { x: 200, y: 150 } },
    { a: { x: 200, y: 150 }, b: { x: 0, y: 150 } },
    { a: { x: 0, y: 150 }, b: { x: 0, y: 0 } },
  ];
  it('keeps your door, removal mark, cut-out, pin and a wall teed into it', async () => {
    const ops = await import('../src/core/ops');
    const s = store();
    s.edit('import', (d) => replaceExistingWalls(d, room, 96));
    const south = s.plan.walls.find((w) => w.kind === 'existing' && s.plan.nodes.find((n) => n.id === w.a)!.y === 0 && s.plan.nodes.find((n) => n.id === w.b)!.y === 0)!;
    const east = s.plan.walls.find((w) => w !== south && s.plan.nodes.find((n) => n.id === w.a)!.x === 200 && s.plan.nodes.find((n) => n.id === w.b)!.x === 200)!;
    s.edit('edits', (d) => {
      ops.addOpening(d, { wallId: south.id, type: 'door', offset: 50, width: 32, height: 80, sill: 0 });
      ops.setWallRemoved(d, east.id, true);
      ops.addCutout(d, east.id, [{ u: 20, v: 10 }, { u: 60, v: 10 }, { u: 60, v: 40 }, { u: 20, v: 40 }]);
      addMarker(d, { type: 'outlet', x: 199, y: 75, z: 12, wallId: east.id, note: '' });
      // A planned wall teed into the north wall splits it in two.
      ops.addWallBetween(d, { x: 120, y: 150 }, { x: 120, y: 60 }, { height: 96, thickness: 4.5 });
    });
    const wallsBefore = s.plan.walls.length;
    // Space Setup again, a hair different.
    const again = room.map((r) => ({ a: { x: r.a.x + 0.4, y: r.a.y - 0.3 }, b: { x: r.b.x + 0.4, y: r.b.y - 0.3 } }));
    s.edit('import again', (d) => replaceExistingWalls(d, again, 96));
    const p = s.plan;
    expect(p.walls.length).toBe(wallsBefore);
    expect(p.walls.find((w) => w.id === south.id)).toBeDefined();
    expect(p.openings.filter((o) => o.wallId === south.id)).toHaveLength(1);
    expect(p.walls.find((w) => w.id === east.id)?.demolish).toBe(true);
    expect(p.cutouts.filter((c) => c.wallId === east.id)).toHaveLength(1);
    expect(fixtureMarkers(p)[0]!.wallId).toBe(east.id);
    // The teed wall still meets the north wall at a shared corner (rooms stay closed).
    const planned = p.walls.find((w) => w.kind === 'new')!;
    const tee = [planned.a, planned.b].find((id) => p.walls.filter((w) => w.a === id || w.b === id).length === 3);
    expect(tee).toBeDefined();
    // And the walls moved onto the new lines.
    const sa = p.nodes.find((n) => n.id === p.walls.find((w) => w.id === south.id)!.a)!;
    expect(sa.y).toBeCloseTo(-0.3, 5);
  });
  it('a wall that is gone is removed, a new one is added', () => {
    const s = store();
    s.edit('import', (d) => replaceExistingWalls(d, room, 96));
    s.edit('import again', (d) => replaceExistingWalls(d, [room[0]!, room[1]!, { a: { x: 200, y: 150 }, b: { x: 0, y: 160 } }], 96));
    expect(s.plan.walls.length).toBe(3);
  });
});
