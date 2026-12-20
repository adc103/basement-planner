import { describe, expect, it, vi } from 'vitest';
import { CornerMotion, settle } from '../src/core/edit-motion';
import { DimensionHUD } from '../src/ui/dimension-hud';
import { Group, Mesh, MeshBasicMaterial } from '@iwsdk/core';

describe('corner feedback', () => {
  it.each([60, 72, 90, 120])('settles once and keeps the accepted corner at %i Hz', hz => {
    const motion = new CornerMotion();
    expect(motion.showPoint).toBe(false);
    motion.accept(false);
    let previous = 1;
    for (let i = 0; i < hz; ++i) {
      motion.step(1 / hz, false);
      expect(motion.radius).toBeGreaterThanOrEqual(previous);
      previous = motion.radius;
    }
    expect(motion.opacity).toBe(0);
    expect(motion.showPoint).toBe(true);
    motion.accept(true);
    motion.step(.01, false);
    expect(motion.opacity).toBeGreaterThan(0);
    motion.step(.25, false);
    expect(motion.showPoint).toBe(false);
  });

  it('keeps the stationary point without a pulse and clears immediately on exit', () => {
    const motion = new CornerMotion();
    motion.accept(false);
    motion.step(.01, true);
    expect(motion.showPoint).toBe(true);
    expect(motion.opacity).toBe(0);
    motion.reset();
    expect(motion.showPoint).toBe(false);
    expect(motion.opacity).toBe(0);
  });

  it('does not overshoot on a slow frame', () => {
    expect(settle(-1, .16)).toBe(0);
    expect(settle(.08, .16)).toBe(.875);
    expect(settle(1, .16)).toBe(1);
  });
});

it('reveals a live dimension once across value updates and preserves caller-controlled opacity', () => {
  const ctx = { measureText: () => ({ width: 80 }), clearRect: vi.fn(), beginPath: vi.fn(),
    roundRect: vi.fn(), fill: vi.fn(), stroke: vi.fn(), fillText: vi.fn() };
  const doc = { createElement: () => ({ getContext: () => ctx }) } as unknown as Document;
  const hud = new DimensionHUD(1, doc);
  const head = new Group();
  const point = { x: 1, y: 1, z: -1 };
  const material = (hud.root.children[0] as Mesh).material as MeshBasicMaterial;
  try {
    hud.show(0, '1 ft', point);
    hud.updateScale(head, .02);
    expect(material.opacity).toBeLessThan(1);
    hud.updateScale(head, .15);
    hud.show(0, '2 ft', point);
    hud.updateScale(head, .01);
    expect(material.opacity).toBe(1);
    hud.hide(0);
    hud.updateScale(head, .02);
    hud.show(0, '2 ft', point);
    hud.updateScale(head, .01);
    expect(material.opacity).toBeLessThan(1);
    hud.setOpacity(0, .3);
    hud.updateScale(head);
    expect(material.opacity).toBe(.3);
  } finally {
    hud.dispose();
  }
});
