import { afterEach, describe, expect, it, vi } from 'vitest';
import { Group, Vector3, XRMesh, type Entity } from '@iwsdk/core';
import { HeadGazeSurfaces } from '../src/capture/head-gaze';
import { roomState } from '../src/app/plan-space';
import { spaceSetupView } from '../src/plan/space-setup';
import { IDENTITY } from '../src/core/alignment';
import { buildAIContext, buildPhotoContext } from '../src/core/aiContext';
import { createEmptyPlan } from '../src/core/plan';
import { INCH_M } from '../src/core/units';

const gaze = { origin: new Vector3(0, 1.5, 0), dir: new Vector3(0, 0, -1) };
function mesh(label = 'couch', bounded = true, position = new Vector3(0, 0, -3)) {
  const object3D = new Group();
  object3D.position.copy(position);
  const values = { isBounded3D: bounded, semanticLabel: label, min: [-1, 0, -.5], max: [1, 2, .5], dimensions: [2, 2, 1] };
  return {
    object3D,
    getValue: (component: unknown, key: keyof typeof values) => component === XRMesh ? values[key] : undefined,
    getVectorView: (_component: unknown, key: keyof typeof values) => values[key],
  } as unknown as Entity;
}
afterEach(() => { roomState.ready = true; spaceSetupView.hidden = false; });

describe('physical scene grounding', () => {
  it('picks the nearest bounded mesh in local coordinates with exact width/depth/height', () => {
    const box = mesh(), farther = mesh('table', true, new Vector3(0, 0, -5));
    const global = mesh('global', false, new Vector3(0, 0, -1));
    const depth = { getDepthInMeters: vi.fn(() => 1) };
    const surfaces = new HeadGazeSurfaces();
    const hit = surfaces.hit([], gaze.origin, gaze.dir, IDENTITY, [global, farther, box], depth)!;
    expect(hit.semanticLabel).toBe('couch');
    expect(hit.objectSizeIn).toEqual([2 / INCH_M, 1 / INCH_M, 2 / INCH_M]);
    expect(hit.distanceIn).toBeCloseTo(2.5 / INCH_M);
    expect(hit.point[2]).toBeCloseTo(1.5 / INCH_M);
    expect(depth.getDepthInMeters).not.toHaveBeenCalled();
    const photo = buildPhotoContext(createEmptyPlan(), IDENTITY, gaze, gaze.dir, hit);
    expect(photo.centerHit).toMatchObject({ kind: 'surface', semanticLabel: 'couch', objectSizeIn: [78.74, 39.37, 78.74] });
  });

  it('falls back to valid center depth and never invents dimensions', () => {
    const surfaces = new HeadGazeSurfaces();
    const depth = { getDepthInMeters: vi.fn(() => 1.25) };
    const direction = new Vector3(0, -.6, -.8);
    const hit = surfaces.hit([], gaze.origin, direction, IDENTITY, [mesh('global', false)], depth)!;
    expect(depth.getDepthInMeters).toHaveBeenCalledWith(.5, .5);
    expect(hit.distanceIn).toBeCloseTo(1.25 / INCH_M);
    expect(hit.point[2]).toBeCloseTo(.75 / INCH_M);
    expect(hit.objectSizeIn).toBeUndefined();
    for (const n of [0, -1, NaN, Infinity, 16]) {
      expect(surfaces.hit([], gaze.origin, direction, IDENTITY, [], { getDepthInMeters: () => n })).toBeNull();
    }
    expect(surfaces.hit([], gaze.origin, direction, IDENTITY, [], { getDepthInMeters: () => { throw Error('expired'); } })).toBeNull();
    roomState.ready = false;
    expect(surfaces.hit([], gaze.origin, direction, IDENTITY, [], depth)).toBeNull();
  });

  it('converts detected centers into plan coordinates and omits absent detections', () => {
    const surfaces = new HeadGazeSurfaces();
    const transform = { theta: Math.PI / 2, tx: 1, tz: 2 };
    const box = mesh('table', true, new Vector3(1, 0, 3));
    const objects = surfaces.detectedObjects([mesh('global', false), box], transform);
    expect(objects).toHaveLength(1);
    expect(objects[0].center[0]).toBeCloseTo(1 / INCH_M);
    expect(objects[0].center[1]).toBeCloseTo(0);
    expect(objects[0].center[2]).toBeCloseTo(1 / INCH_M);
    const plan = createEmptyPlan();
    expect(buildAIContext(plan, [], null, null, objects).detectedObjects).toEqual([
      { label: 'table', center: [39.37, 0, 39.37], size: [78.74, 39.37, 78.74] },
    ]);
    expect(buildAIContext(plan, [], null)).not.toHaveProperty('detectedObjects');
    expect(buildAIContext(plan, [], null, null, [])).not.toHaveProperty('detectedObjects');
    roomState.ready = false;
    expect(surfaces.detectedObjects([box], transform)).toEqual([]);
  });
});
