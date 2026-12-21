import { expect, it, vi } from 'vitest';
import { Mesh, type BufferGeometry, type MeshStandardMaterial } from '@iwsdk/core';
import { createEmptyPlan } from '../src/core/plan.js';
import { objectPreset } from '../src/core/fixtures.js';
import { FloorPlacement } from '../src/core/placement.js';
import { FloorPreview } from '../src/ui/floor-preview.js';
import type { DimensionHUD } from '../src/ui/dimension-hud.js';
import { INCH_M } from '../src/core/units.js';

const pose = { theta: Math.PI / 2, tx: 1, tz: -2 };
const hud = { show: vi.fn(), clearFrom: vi.fn() } as unknown as DimensionHUD;

function placement(id: string) {
  const preset = objectPreset(id);
  if (preset?.shape !== 'box') throw new Error(id);
  const p = new FloorPlacement(createEmptyPlan(), preset);
  p.aim({ x: 20, y: 10 });
  return p;
}

it('fades a full-sized table at the floor and reuses the same meshes after switching presets', () => {
  const preview = new FloorPreview();
  const table = placement('table');
  preview.show(table, pose, hud, .01);
  const group = preview.mesh.getObjectByName('Preview:table')!;
  const part = group.children[0] as Mesh<BufferGeometry, MeshStandardMaterial>;
  const geometry = part.geometry;
  const dispose = vi.spyOn(geometry, 'dispose');
  expect(preview.mesh.material.visible).toBe(false);
  expect(preview.mesh.scale.x).toBeCloseTo(60 * INCH_M);
  expect(preview.mesh.position.x).toBeCloseTo(1 - 10 * INCH_M);
  expect(preview.mesh.position.z).toBeCloseTo(-2 + 20 * INCH_M);
  preview.mesh.updateMatrixWorld(true);
  expect(group.matrixWorld.elements[13]).toBeCloseTo(0);
  const initial = part.material.opacity;
  preview.show(table, pose, hud, .2);
  expect(part.material.opacity).toBeGreaterThan(initial);
  expect(preview.mesh.scale.x).toBeCloseTo(60 * INCH_M);
  preview.show(placement('custom-box'), pose, hud, .01);
  expect(preview.mesh.material.visible).toBe(true);
  expect(group.parent).toBeNull();
  preview.show(table, pose, hud, .01);
  expect(preview.mesh.getObjectByName('Preview:table')).toBe(group);
  preview.hide(hud);
  expect(preview.mesh.visible).toBe(false);
  preview.dispose();
  expect(dispose).toHaveBeenCalledTimes(1);
});

it('shows each built-in floor model without adding anything to the plan', () => {
  const preview = new FloorPreview();
  for (const id of ['couch', 'storage', 'furnace', 'water-heater', 'post']) {
    const p = placement(id);
    preview.show(p, pose, hud, .02);
    expect(preview.mesh.getObjectByName('Preview:' + id)?.children.length).toBeGreaterThan(0);
    expect(p.plan.fixtures).toHaveLength(0);
  }
  preview.dispose();
});
