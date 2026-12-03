import { describe, expect, it } from 'vitest';
import { produce } from 'immer';
import { addOpening, addWallBetween, setWallCut, setWallRemoved } from '../src/core/ops';
import { createEmptyPlan, type Plan } from '../src/core/plan';
import { revealBoxes, REVEAL_SLACK_IN } from '../src/core/reveal';

function plan(kind: 'new' | 'existing'): Plan {
  return produce(createEmptyPlan(), (d) => {
    addWallBetween(d, { x: 0, y: 0 }, { x: 120, y: 0 }, { height: 96, thickness: 8, kind });
  });
}

describe('revealBoxes', () => {
  it('shows nothing for a plain plan', () => {
    expect(revealBoxes(plan('existing'))).toEqual([]);
  });

  it('a removed real wall reveals its whole length and height', () => {
    const p = produce(plan('existing'), (d) => setWallRemoved(d, d.walls[0]!.id, true));
    const [b] = revealBoxes(p);
    expect(b).toMatchObject({ why: 'removed', cx: 60, cy: 0, length: 120, y0: 0, y1: 96, depth: 8 + 2 * REVEAL_SLACK_IN });
    expect(b!.angle).toBeCloseTo(0);
  });

  it('new walls cannot be removed or cut', () => {
    const p = produce(plan('new'), (d) => {
      setWallRemoved(d, d.walls[0]!.id, true);
      setWallCut(d, d.walls[0]!.id, 40);
    });
    expect(p.walls[0]!.demolish).toBe(false);
    expect(revealBoxes(p)).toEqual([]);
  });

  it('a new door cut into a real wall reveals just the opening; an existing door does not', () => {
    const p = produce(plan('existing'), (d) => {
      const id = d.walls[0]!.id;
      addOpening(d, { wallId: id, type: 'door', offset: 30, width: 32, height: 80, kind: 'new' });
      addOpening(d, { wallId: id, type: 'door', offset: 90, width: 32, height: 80, kind: 'existing' });
    });
    const boxes = revealBoxes(p);
    expect(boxes).toHaveLength(1);
    expect(boxes[0]).toMatchObject({ why: 'opening', length: 32, y0: 0, y1: 80 });
    expect(boxes[0]!.cx).toBeCloseTo(30);
  });

  it('a half wall reveals above the cut, and openings stop at the cut', () => {
    const p = produce(plan('existing'), (d) => {
      const id = d.walls[0]!.id;
      setWallCut(d, id, 42);
      addOpening(d, { wallId: id, type: 'opening', offset: 60, width: 30, height: 80, kind: 'new' });
    });
    const boxes = revealBoxes(p);
    expect(boxes.map((b) => b.why).sort()).toEqual(['half', 'opening']);
    expect(boxes.find((b) => b.why === 'half')).toMatchObject({ y0: 42, y1: 96, length: 120 });
    expect(boxes.find((b) => b.why === 'opening')).toMatchObject({ y1: 42 });
  });

  it('removing a wall clears its cut, and cutting to full height clears the cut', () => {
    let p = produce(plan('existing'), (d) => setWallCut(d, d.walls[0]!.id, 42));
    p = produce(p, (d) => setWallRemoved(d, d.walls[0]!.id, true));
    expect(p.walls[0]!.cutHeight).toBeUndefined();
    p = produce(p, (d) => setWallCut(d, d.walls[0]!.id, 200));
    expect(p.walls[0]!.cutHeight).toBeUndefined();
    expect(p.walls[0]!.demolish).toBe(true);
  });
});
