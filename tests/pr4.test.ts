import { describe, expect, it } from 'vitest';
import { createPlanSession } from '../src/app/planSession';
import { buildAIContext } from '../src/core/aiContext';
import { fixtureFootprint } from '../src/core/fixtures';
import { addOpening, addWallBetween, deleteFixture, updateFixture, upsertRoom } from '../src/core/ops';
import { VARIANTS_KEY } from '../src/core/persistence';
import { createEmptyPlan, parsePlan } from '../src/core/plan';
import { applyProposal, ProposalReview } from '../src/core/proposal';
import { fixturesFromScan, reconcileScanFixtures } from '../src/core/roomScan';
import { resolveRooms } from '../src/core/rooms';
import { PlanStore } from '../src/core/store';
import { materialTakeoff } from '../src/core/takeoff';
import { proposalHighlightPositions } from '../src/plan/plan-view';

const fixtureBox = {
  id: 'bench', kind: 'new', shape: 'box', label: 'Bench', category: 'storage',
  x: 30, y: 40, z: 0, width: 20, depth: 12, height: 18, attachment: { kind: 'floor' },
};

function seededWall(kind: 'existing' | 'new' = 'existing') {
  const store = new PlanStore(createEmptyPlan(new Date(0)));
  const wall = store.edit('Wall', (d) => addWallBetween(d, { x: 0, y: 0 }, { x: 144, y: 0 },
    { thickness: 4, height: 96, kind }))!;
  return { store, wall };
}

describe('unified fixtures', () => {
  it('migrates every v2 fixture collection and retains attachments, dimensions and IDs', () => {
    const { store, wall } = seededWall();
    const plan = parsePlan({
      ...store.plan, version: 2,
      markers: [{ id: 'pin', type: 'panel', x: 20, y: 2, z: 50, wallId: wall, note: 'Main panel' }],
      wallItems: [{ id: 'screen', label: 'screen', wallId: wall, side: 1, u0: 20, u1: 40, v0: 45, v1: 57 }],
      soffits: [{ id: 'duct', bottom: 84, poly: [{ x: 0, y: 0 }, { x: 30, y: 0 }, { x: 30, y: 8 }, { x: 0, y: 8 }] }],
      obstacles: [{ id: 'chair', label: 'chair', poly: [{ x: 1, y: 1 }, { x: 4, y: 1 }, { x: 4, y: 8 }], height: 20 }],
      boxes: [{ id: 'built-in', label: 'Counter', poly: [{ x: 0, y: 0 }, { x: 12, y: 0 }, { x: 12, y: 6 }], z0: 10, z1: 36 }],
    });
    expect(plan.version).toBe(3);
    expect(plan.fixtures).toMatchObject([
      { id: 'pin', shape: 'point', category: 'panel', attachment: { wallId: wall } },
      { id: 'screen', shape: 'rect', z: 45, width: 20, height: 12, attachment: { offset: 30, wallId: wall } },
      { id: 'duct', shape: 'box', category: 'soffit', z: 84, width: 30, depth: 8 },
      { id: 'chair', shape: 'box', category: 'chair', kind: 'real' },
      { id: 'built-in', shape: 'box', z: 10, height: 26, kind: 'new' },
    ]);
    expect(plan).not.toHaveProperty('markers');
    expect(parsePlan(JSON.parse(JSON.stringify(plan)))).toEqual(plan);
  });

  it('imports rects and volumes, keeps manual edits on refresh and remembers deleted detections', () => {
    const { store, wall } = seededWall();
    const corners = (points: number[][]) => points.map(([x, y, z]) => ({ p: { x, y }, z }));
    const items = [
      { label: 'SCREEN', corners: corners([[0, 2, 40], [40, 2, 40], [40, 2, 60], [0, 2, 60]]) },
      { label: 'COUCH', corners: corners([[3, 40, 2], [39, 40, 22], [39, 58, 2], [3, 58, 22]]) },
    ];
    const scanned = fixturesFromScan(store.plan, items);
    const screen = scanned.find((f) => f.category === 'screen')!;
    const couch = scanned.find((f) => f.category === 'couch')!;
    expect(screen).toMatchObject({ shape: 'rect', attachment: { wallId: wall, side: 1 } });
    expect(couch).toMatchObject({ shape: 'box', width: 36, depth: 18, height: 20 });
    store.edit('Scan', (d) => { d.fixtures = scanned; });
    store.edit('Resize', (d) => updateFixture(d, couch.id, { width: 42 }));
    store.edit('Delete', (d) => deleteFixture(d, screen.id));
    expect(reconcileScanFixtures(store.plan, scanned)).toMatchObject([{ id: couch.id, width: 42, source: 'manual' }]);
    expect(fixtureFootprint(store.plan, store.plan.fixtures[0]!)[0]?.x).toBe(0);
    store.undo();
    expect(store.plan.fixtures).toHaveLength(2);
  });
});

describe('proposal operations and payload', () => {
  it('adds linked walls and openings, removes a real wall, paints, moves and resizes a fixture in one undo', () => {
    const { store, wall } = seededWall();
    const base = store.plan;
    const review = new ProposalReview();
    review.propose(base, {
      summary: 'New partition and bench',
      changes: [
        { kind: 'addWall', ref: 'partition', a: { x: 0, y: 72 }, b: { x: 144, y: 72 } },
        { kind: 'addOpening', opening: { type: 'door', wallId: 'partition', offset: 50, width: 32, height: 80 } },
        { kind: 'setWallPaint', id: 'partition', paint: 'gray' },
        { kind: 'markWallForRemoval', id: wall },
        { kind: 'placeFixture', fixture: fixtureBox },
        { kind: 'moveFixture', id: 'bench', move: { x: 42, y: 92, z: 2 } },
        { kind: 'resizeFixture', id: 'bench', size: { height: 20 } },
      ],
    });
    const after = review.effectivePlan(base);
    expect(after.walls).toMatchObject([{ demolish: true }, { paint: 'gray' }]);
    expect(after.openings[0]?.wallId).toBe(after.walls[1]?.id);
    expect(after.fixtures).toMatchObject([{ x: 42, y: 92, z: 2, height: 20 }]);
    expect(review.changedOpenings.size).toBe(1);
    expect(review.changedFixtures.has('bench')).toBe(true);
    expect(proposalHighlightPositions(after, review).length).toBeGreaterThan(72);
    review.previewCompareMode = 'before';
    expect(review.effectivePlan(base)).toBe(base);
    expect(review.apply(store)).toBe(true);
    expect(store.undo()).toBe('Apply design proposal');
    expect(store.plan).toEqual(base);
  });

  it('rejects a locked wall, overlapping openings and invalid fixture sizes atomically', () => {
    const { store, wall } = seededWall('new');
    store.edit('Opening', (d) => { addOpening(d, { type: 'door', wallId: wall, offset: 50, width: 30, height: 80 }); });
    const before = store.plan;
    expect(() => applyProposal(before, { summary: 'Invalid', changes: [
      { kind: 'setWallPaint', id: wall, paint: 'white' },
      { kind: 'addOpening', opening: { type: 'door', wallId: wall, offset: 55, width: 30, height: 80 } },
    ] })).toThrow(/does not fit/);
    expect(before.walls[0]?.paint).toBeNull();
    store.edit('Lock', (d) => { d.walls[0]!.locked = true; });
    expect(() => applyProposal(store.plan, { summary: 'Paint', changes: [{ kind: 'setWallPaint', id: wall, paint: 'white' }] })).toThrow(/locked/);
    expect(() => applyProposal(before, { summary: 'Resize', changes: [{ kind: 'resizeFixture', id: 'bench', size: { width: 0 } }] })).toThrow();
  });

  it('serializes a deterministic inch-based payload with marks, bounds and clearances', () => {
    const { store, wall } = seededWall('new');
    store.edit('Door', (d) => { addOpening(d, { type: 'door', wallId: wall, offset: 50, width: 32, height: 80 }); });
    const plan = applyProposal(store.plan, { summary: 'Panel', changes: [{ kind: 'placeFixture', fixture: {
      ...fixtureBox, id: 'panel', shape: 'point', category: 'panel', x: 20, y: 2, z: 48, height: 4, width: 4, depth: 4,
      attachment: { kind: 'wall', wallId: wall, offset: 20, side: 1 },
    } }] });
    const marks = [{ id: 'point', kind: 'point', surface: 'floor', x: 4.123, y: 8, z: 0 }] as const;
    const selected = { id: 'panel', kind: 'fixture' };
    const context = buildAIContext(plan, marks, selected);
    expect(JSON.stringify(context)).toBe(JSON.stringify(buildAIContext(structuredClone(plan), marks, selected)));
    expect(context.fixtures[0]?.bounds).toEqual([[18, 0, 48], [22, 4, 52]]);
    expect(context.marks[0]).toMatchObject({ point: [4.12, 8, 0] });
    expect(context.clearances.doors[0]).toMatchObject({ toA: 34, toB: 78, swingRadius: 32 });
    expect(context.clearances.panels[0]).toMatchObject({ wall, side: 1, planningEnvelope: [30, 36, 78] });
    expect(context.selection).toEqual(selected);
  });
});

describe('companion changes', () => {
  it('checks a narrow hallway after collapsing collinear edges and includes drywall waste', () => {
    const store = new PlanStore(createEmptyPlan());
    store.edit('Hall', (d) => {
      const points = [{ x: 0, y: 0 }, { x: 48, y: 0 }, { x: 144, y: 0 }, { x: 144, y: 36 }, { x: 0, y: 36 }];
      for (let i = 0; i < points.length; i++) addWallBetween(d, points[i]!, points[(i + 1) % points.length]!, { height: 96, thickness: 4 });
      upsertRoom(d, { x: 70, y: 18 }, { name: 'Hallway' });
    });
    const { plan } = store;
    const rooms = resolveRooms(plan);
    expect(rooms[0]?.face?.inner).toHaveLength(5);
    const takeoff = materialTakeoff(plan, rooms);
    expect(takeoff.narrowHallways).toEqual([{ name: 'Hallway', clearIn: 32 }]);
    expect(takeoff.drywallSqFt).toBe(480);
    expect(takeoff.drywallSheets).toBe(17);
  });

  it('clears stored variants and updates the live companion from either start-over entry point', () => {
    const values = new Map([[VARIANTS_KEY, 'old variants']]);
    const session = createPlanSession({ storage: {
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => { values.set(key, value); },
      removeItem: (key) => { values.delete(key); },
    } });
    let calls = 0;
    session.onStartOver(() => calls++);
    session.store.edit('Name', (d) => { d.name = 'Old plan'; });
    expect(session.startOver().variantsReset).toBe(true);
    expect(values.has(VARIANTS_KEY)).toBe(false);
    expect(calls).toBe(1);
    expect(session.backups()[0]?.plan?.name).toBe('Old plan');
    session.dispose();
  });
});
