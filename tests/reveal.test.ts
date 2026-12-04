import { describe, expect, it } from 'vitest';
import { produce } from 'immer';
import { addCutout, addOpening, addWallBetween, deleteWall, rectCutout, setWallRemoved, splitWall } from '../src/core/ops';
import { createEmptyPlan, parsePlan, type Plan } from '../src/core/plan';
import { ccw, outlineBounds, revealShapes, REVEAL_SLACK_IN } from '../src/core/reveal';

function plan(kind: 'new' | 'existing'): Plan {
  return produce(createEmptyPlan(), (d) => {
    addWallBetween(d, { x: 0, y: 0 }, { x: 120, y: 0 }, { height: 96, thickness: 8, kind });
  });
}

describe('revealShapes', () => {
  it('shows nothing for a plain plan', () => {
    expect(revealShapes(plan('existing'))).toEqual([]);
  });

  it('a removed real wall reveals its whole face', () => {
    const p = produce(plan('existing'), (d) => setWallRemoved(d, d.walls[0]!.id, true));
    const [s] = revealShapes(p);
    expect(s).toMatchObject({ why: 'removed', ax: 0, ay: 0, depth: 8 + 2 * REVEAL_SLACK_IN });
    expect(outlineBounds(s!.outline)).toEqual({ u0: 0, u1: 120, v0: 0, v1: 96 });
  });

  it('new walls cannot be removed or cut', () => {
    const p = produce(plan('new'), (d) => {
      setWallRemoved(d, d.walls[0]!.id, true);
      expect(addCutout(d, d.walls[0]!.id, rectCutout({ u: 10, v: 10 }, { u: 40, v: 50 }))).toBeNull();
    });
    expect(p.walls[0]!.demolish).toBe(false);
    expect(revealShapes(p)).toEqual([]);
  });

  it('a new door cut into a real wall reveals just the opening; an existing door does not', () => {
    const p = produce(plan('existing'), (d) => {
      const id = d.walls[0]!.id;
      addOpening(d, { wallId: id, type: 'door', offset: 30, width: 32, height: 80, kind: 'new' });
      addOpening(d, { wallId: id, type: 'door', offset: 90, width: 32, height: 80, kind: 'existing' });
    });
    const shapes = revealShapes(p);
    expect(shapes).toHaveLength(1);
    expect(shapes[0]!.why).toBe('opening');
    expect(outlineBounds(shapes[0]!.outline)).toEqual({ u0: 14, u1: 46, v0: 0, v1: 80 });
  });

  it('a cut-out of any shape reveals that shape, kept inside the wall', () => {
    const p = produce(plan('existing'), (d) => {
      const id = d.walls[0]!.id;
      // A triangle, one corner past the wall's top: clamped to the wall.
      expect(addCutout(d, id, [{ u: 20, v: 30 }, { u: 80, v: 30 }, { u: 50, v: 130 }])).not.toBeNull();
    });
    const [s] = revealShapes(p);
    expect(s!.why).toBe('cutout');
    expect(s!.outline).toEqual([{ u: 20, v: 30 }, { u: 80, v: 30 }, { u: 50, v: 96 }]);
  });

  it('ignores stray taps: a sliver or a tiny shape is not a cut-out', () => {
    produce(plan('existing'), (d) => {
      const id = d.walls[0]!.id;
      expect(addCutout(d, id, rectCutout({ u: 10, v: 10 }, { u: 11, v: 60 }))).toBeNull();
      expect(addCutout(d, id, [{ u: 10, v: 10 }, { u: 40, v: 10 }, { u: 70, v: 10.5 }])).toBeNull();
    });
  });

  it('a removed wall takes its cut-outs into the one big window', () => {
    const p = produce(plan('existing'), (d) => {
      const id = d.walls[0]!.id;
      addCutout(d, id, rectCutout({ u: 10, v: 10 }, { u: 40, v: 50 }));
      setWallRemoved(d, id, true);
    });
    expect(revealShapes(p).map((s) => s.why)).toEqual(['removed']);
  });

  it('cut-outs follow their wall: split, deleted, saved and loaded', () => {
    let p = produce(plan('existing'), (d) => {
      addCutout(d, d.walls[0]!.id, rectCutout({ u: 80, v: 10 }, { u: 100, v: 50 }));
    });
    p = produce(p, (d) => void splitWall(d, d.walls[0]!.id, 0.5));
    // Now on the second half, 60 in shorter along it.
    expect(p.cutouts[0]!.wallId).toBe(p.walls[1]!.id);
    expect(outlineBounds(p.cutouts[0]!.points)).toEqual({ u0: 20, u1: 40, v0: 10, v1: 50 });
    expect(parsePlan(JSON.parse(JSON.stringify(p))).cutouts).toHaveLength(1);
    p = produce(p, (d) => deleteWall(d, d.walls[1]!.id));
    expect(p.cutouts).toEqual([]);
  });

  it('ccw turns a clockwise outline around', () => {
    const cw = [{ u: 0, v: 0 }, { u: 0, v: 1 }, { u: 1, v: 1 }];
    expect(ccw(cw)).toEqual([...cw].reverse());
    expect(ccw([...cw].reverse())).toEqual([...cw].reverse());
  });
});
