import { expect, it } from 'vitest';
import { pickHandle } from '../src/core/handles.js';

const ray = { origin: { x: 0, y: .914, z: -.12 }, dir: { x: 0, y: 0, z: -1 } };
const node = (nodeId: string) => ({ kind: 'node' as const, nodeId, x: 0, y: 0, z: 36 });
const near = node('near'), far = node('far');
const middle = { kind: 'wall' as const, wallId: 'wall', x: 0, y: 0, z: 36 };
const at = (z: number, x = 0) => ({ position: { x, y: .9144, z } });

it('selects the front corner of an end-on wall in either endpoint order', () => {
  expect(pickHandle(ray, [far, near, middle], [at(-4.064), at(-1.016), at(-2.54)])).toBe(near);
  expect(pickHandle(ray, [near, far, middle], [at(-1.016), at(-4.064), at(-2.54)])).toBe(near);
});

it('keeps a direct hit in front of a better centered handle but lets you aim past its edge', () => {
  expect(pickHandle(ray, [far, near], [at(-4), at(-1, .03)])).toBe(near);
  expect(pickHandle(ray, [near, far], [at(-1, .05), at(-4)])).toBe(far);
});

it('preserves forgiving aim, same-depth precision and rejection behind the pointer', () => {
  expect(pickHandle(ray, [near, far], [at(-1, .07), at(-4, .06)])).toBe(far);
  expect(pickHandle(ray, [near, far], [at(-1, .03), at(-1, .01)])).toBe(far);
  expect(pickHandle(ray, [near, far], [at(.5), at(-4, .2)])).toBeNull();
  expect(pickHandle(ray, [], [at(-1)])).toBeNull();
});
