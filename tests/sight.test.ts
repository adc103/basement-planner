import { describe, expect, it } from 'vitest';
import type { Plan } from '../src/core/plan.js';
import { Sight } from '../src/core/sight.js';

/** Two rooms side by side: outer box 200 x 100, with a wall down the middle. */
function plan(openings: unknown[] = [], demolish = false): Plan {
  const nodes = [['a', 0, 0], ['b', 100, 0], ['c', 200, 0], ['d', 200, 100], ['e', 100, 100], ['f', 0, 100]]
    .map(([id, x, y]) => ({ id, x, y }));
  const walls = [['ab', 'a', 'b'], ['bc', 'b', 'c'], ['cd', 'c', 'd'], ['de', 'd', 'e'], ['ef', 'e', 'f'], ['fa', 'f', 'a'], ['mid', 'b', 'e']]
    .map(([id, a, b]) => ({ id, a, b, thickness: 4.5, height: 96, ...(id === 'mid' && demolish ? { demolish } : {}) }));
  return { nodes, walls, openings } as unknown as Plan;
}
const here = { x: 50, y: 50 };

describe('what you can see from where you stand', () => {
  it('sees the walls of its own room and not the far ones', () => {
    const seen = new Sight(plan()).walls(here, new Map());
    for (const id of ['ab', 'ef', 'fa', 'mid']) expect(seen.get(id), id).toBe(true);
    for (const id of ['bc', 'cd', 'de']) expect(seen.get(id), id).toBe(false);
  });
  it('sees through a doorway, and past a wall that is coming out', () => {
    const door = { id: 'o', wallId: 'mid', offset: 50, width: 36, sill: 0, height: 80 };
    expect(new Sight(plan([door])).walls(here, new Map()).get('cd')).toBe(true);
    expect(new Sight(plan([], true)).walls(here, new Map()).get('cd')).toBe(true);
  });
  it('hides a label in the next room but not one on the wall itself', () => {
    const sight = new Sight(plan());
    expect(sight.clear(here, 150, 50)).toBe(false);
    expect(sight.clear(here, 150, 50, 1)).toBe(true);
    expect(sight.clear(here, 103, 50)).toBe(true);
  });
});
