import { describe, expect, it } from 'vitest';
import { createEmptyPlan } from '../src/core/plan';
import { PlanStore } from '../src/core/store';
import { wallHint } from '../src/core/wall-run';

const a = { x: 0, y: 0 }, b = { x: 48, y: 0 }, c = { x: 48, y: 60 };

describe('wall drawing', () => {
  it('distinguishes starting snaps, cancelling, finishing and closing', () => {
    expect(wallHint('midpoint', undefined, null, a, 0, false)).toBe('Midpoint');
    expect(wallHint('grid', undefined, a, a, 0, false)).toBe('Pinch to cancel');
    expect(wallHint('endpoint', a, b, b, 0, false)).toBe('Pinch to finish');
    expect(wallHint('endpoint', b, c, a, 76, true)).toContain('Close loop');
  });
  it('uses the clear span and the corner angle even on rotated runs', () => {
    expect(wallHint('angle', a, b, c, 56, false)).toBe(`4' 8" · 90°`);
    expect(wallHint('angle', a, { x: 10, y: 10 }, { x: 0, y: 20 }, 14, false)).toContain('90°');
    expect(wallHint('grid', a, b, { x: 70, y: 0 }, 22, false)).toContain('Straight');
  });
  it('keeps same-named runs distinct through undo, redo and branching', () => {
    const store = new PlanStore(createEmptyPlan());
    const first = Symbol(), next = Symbol();
    const history: (symbol | undefined)[] = [];
    store.subscribe((_, reason, source) => { if (reason !== 'edit') history.push(source); });
    const step = (source?: symbol) => store.edit('Add wall', d => { d.settings.wallHeight++; }, source);
    step(first);
    step(next);
    store.undo();
    store.redo();
    store.undo();
    step();
    expect(store.canRedo).toBe(false);
    store.undo();
    store.undo();
    expect(history).toEqual([next, next, next, undefined, first]);
  });
});
