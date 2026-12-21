import { expect, it } from 'vitest';
import { handleHint } from '../src/core/handles.js';

const base = { id: 'a', region: false, x: 0, y: 0, z: 0 } as const;

it('names the actual resize axes, including corners', () => {
  const grip = { ...base, kind: 'volume-resize', sx: 1, sy: -1, top: false } as const;
  expect(handleHint(grip)).toBe('Width and depth');
  expect(handleHint({ ...grip, sy: 0 })).toBe('Width');
  expect(handleHint({ ...grip, sx: 0 })).toBe('Depth');
  expect(handleHint({ ...grip, sx: 0, sy: 0, top: true })).toBe('Height');
  expect(handleHint({ ...base, kind: 'volume-rotate' })).toBe('Rotate');
});

it('distinguishes a wall slide from moving a corner and resizing an opening', () => {
  expect(handleHint({ ...base, kind: 'wall', wallId: 'w' })).toBe('Slide wall');
  expect(handleHint({ ...base, kind: 'node', nodeId: 'a' })).toBe('Move corner');
  const grip = { ...base, kind: 'aperture', wallId: 'w', cutout: false } as const;
  expect(handleHint({ ...grip, edge: 'move' })).toBe('Move opening');
  expect(handleHint({ ...grip, edge: 'left' })).toBe('Width');
  expect(handleHint({ ...grip, edge: 'top' })).toBe('Height');
  expect(handleHint({ ...grip, edge: 'left-top', cutout: true })).toBe('Resize corner');
});
