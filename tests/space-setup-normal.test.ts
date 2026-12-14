import { Object3D, Vector3, XRPlane, type Entity } from '@iwsdk/core';
import { describe, expect, it } from 'vitest';
import { collectPlanes } from '../src/plan/space-setup';

describe('Space Setup plane normals', () => {
  const polygon = [{ x: -1, y: 0, z: -1 }, { x: 1, y: 0, z: -1 }, { x: 1, y: 0, z: 1 }];
  function entity(object3D: Object3D, semanticLabel: string): Entity {
    return {
      object3D,
      getValue: (component: unknown, field: string) => component === XRPlane && field === '_plane' ? { semanticLabel, polygon } : undefined,
    } as unknown as Entity;
  }
  it('transforms local -Y, not +Y, into the room-facing world normal', () => {
    const parent = new Object3D();
    parent.rotation.y = Math.PI / 3;
    const object = new Object3D();
    object.rotation.x = Math.PI / 2;
    object.position.set(2, 1, -3);
    parent.add(object);
    parent.updateMatrixWorld(true);
    const [wall, floor] = collectPlanes([entity(object, 'WALL'), entity(new Object3D(), 'floor')]);
    const expected = new Vector3(0, -1, 0).transformDirection(object.matrixWorld);
    expect(wall!.label).toBe('wall');
    expect(wall!.normal).toBeDefined();
    expect(wall!.normal!.x).toBeCloseTo(expected.x, 8);
    expect(wall!.normal!.y).toBeCloseTo(expected.y, 8);
    expect(wall!.normal!.z).toBeCloseTo(expected.z, 8);
    expect(new Vector3(wall!.normal!.x, wall!.normal!.y, wall!.normal!.z).dot(expected)).toBeCloseTo(1, 8);
    expect(floor!.normal).toBeUndefined();
  });
});
