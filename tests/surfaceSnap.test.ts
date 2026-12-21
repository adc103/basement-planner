import { describe, expect, it } from 'vitest';
import { createEmptyPlan } from '../src/core/plan';
import { PlanStore } from '../src/core/store';
import { addWallBetween, adjustFixture, placeFixture } from '../src/core/ops';
import { BoxWallContact, CORNER_RESIST_IN, PULL_AWAY_IN, surfaceSnap, wallFaces, type Surface } from '../src/core/surfaceSnap';

// An L corner: wall A along x (0..120) and wall B up from its end (x = 120), both 4 in thick.
function corner() {
  const s = new PlanStore(createEmptyPlan());
  s.edit('walls', (d) => {
    addWallBetween(d, { x: 0, y: 0 }, { x: 120, y: 0 }, { height: 96, thickness: 4, kind: 'new' });
    addWallBetween(d, { x: 120, y: 0 }, { x: 120, y: 120 }, { height: 96, thickness: 4, kind: 'new' });
  });
  return s.plan;
}

describe('snapping by the face', () => {
  const plan = corner();
  const faces = wallFaces(plan);
  const [A, B] = plan.walls;

  it('the back lands on a wall face, the bottom on the floor', () => {
    const r = surfaceSnap({ x: 60, y: 5, z: 40 }, null, faces);
    expect(r.on).toEqual({ kind: 'wall', wallId: A!.id, side: 1 });
    expect(r.p.y).toBeCloseTo(2, 6); // the face, 2 in off the centre line
    expect(r.changed).toBe(true);
    const f = surfaceSnap({ x: 60, y: 60, z: 2 }, null, faces);
    expect(f.on).toEqual({ kind: 'floor' });
    expect(f.p.z).toBe(0);
  });

  it('stays on the face while sliding along it, a little off it', () => {
    let on: Surface | null = { kind: 'wall', wallId: A!.id, side: 1 };
    for (const [x, y] of [[20, 6], [50, 9], [90, 3]]) {
      const r = surfaceSnap({ x: x!, y: y!, z: 30 }, on, faces);
      expect(r.on).toEqual(on);
      expect(r.p.y).toBeCloseTo(2, 6);
      expect(r.changed).toBe(false);
      on = r.on;
    }
  });

  it('pulling well away lets go', () => {
    const on: Surface = { kind: 'wall', wallId: A!.id, side: 1 };
    const r = surfaceSnap({ x: 60, y: 2 + PULL_AWAY_IN + 4, z: 40 }, on, faces);
    expect(r.on).toBeNull();
    expect(r.changed).toBe(true);
  });

  it('resists at the corner, then moves onto the other wall', () => {
    const on: Surface = { kind: 'wall', wallId: A!.id, side: 1 };
    // Wall A's room-side face ends where it meets wall B's face (x = 118).
    const near = surfaceSnap({ x: 118 + CORNER_RESIST_IN - 1, y: 4, z: 40 }, on, faces);
    expect(near.on).toEqual(on);
    expect(near.p.x).toBeCloseTo(118, 6);
    const past = surfaceSnap({ x: 117, y: 2 + PULL_AWAY_IN - 2, z: 40 }, on, faces);
    expect(past.on).toEqual(on); // still on A, though B's face is nearer: no flicking at the corner
    const round = surfaceSnap({ x: 116, y: 30, z: 40 }, on, faces);
    expect(round.on).toEqual({ kind: 'wall', wallId: B!.id, side: 1 });
    expect(round.changed).toBe(true);
  });
});

describe('furniture in contact with a wall', () => {
  const faces = wallFaces(corner(), true);
  const box = { x: 60, y: 12, z: 0, width: 48, depth: 20, yaw: 0 };

  it('slides a long box at the chosen angle and lets go on deliberate pull-away', () => {
    const contact = new BoxWallContact(faces, box);
    const turn = contact.fit(box, box, 48, 20, Math.PI / 2)!;
    expect(turn.y).toBeCloseTo(26);
    const slide = contact.fit({ x: 70, y: 13 }, box, 48, 20, Math.PI / 4)!;
    expect(slide.x).toBeCloseTo(70);
    expect(slide.y).toBeCloseTo(2 + 34 * Math.SQRT1_2);
    expect(contact.fit({ x: 70, y: 24 }, box, 48, 20, 0)).toBeNull();
    expect(contact.fit(box, box, 48, 20, 0)).toBeNull();
  });

  it('does not attract a nearby object, an extension past an endpoint, or a box above the wall', () => {
    for (const start of [{ ...box, y: 13 }, { ...box, x: -40 }, { ...box, z: 96 }])
      expect(new BoxWallContact(faces, start).fit(start, start, 48, 20, 1)).toBeNull();
  });

  it('keeps both sides of a corner through inspector edits and undoes the pose with the size', () => {
    const store = new PlanStore(corner());
    store.edit('place', d => {
      placeFixture(d, { ...box, x: 94, shape: 'box', category: 'desk', kind: 'new',
        attachment: { kind: 'floor' }, height: 30 }, 'desk');
    });
    store.edit('turn', d => adjustFixture(d, 'desk', { yaw: Math.PI / 2 }));
    const desk = () => store.plan.fixtures[0]!;
    expect(desk().x).toBeCloseTo(108);
    expect(desk().y).toBeCloseTo(26);
    store.edit('widen', d => adjustFixture(d, 'desk', { width: 60 }));
    expect(desk().y).toBeCloseTo(32);
    store.undo();
    expect(desk().width).toBe(48);
    expect(desk().y).toBeCloseTo(26);
    store.undo();
    expect(desk()).toMatchObject({ x: 94, y: 12, yaw: 0 });
  });
});
