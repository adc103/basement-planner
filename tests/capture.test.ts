import { describe, expect, it } from 'vitest';
import { strToU8, zipSync } from 'fflate';
import { analyzeMesh, pickCaptureFiles } from '../src/core/capture';
// @ts-expect-error plain JS fixture
import { roomMesh } from '../scripts/fixtures/room-mesh.mjs';

describe('pickCaptureFiles', () => {
  it('finds the mesh, splat and info in any folder', () => {
    const files = pickCaptureFiles({
      'scan_123/scene_mesh.glb': new Uint8Array([1]),
      'scan_123/123.spz': new Uint8Array([2]),
      'scan_123/capture_info.json': strToU8('{"name":"Basement"}'),
    });
    expect('error' in files).toBe(false);
    if ('error' in files) return;
    expect(files.mesh[0]).toBe(1);
    expect(files.spz?.[0]).toBe(2);
    expect(files.info).toEqual({ name: 'Basement' });
  });
  it('explains when the mesh is missing', () => {
    expect(pickCaptureFiles({ 'x.spz': new Uint8Array([2]) })).toHaveProperty('error');
  });
  it('works with a real zip round trip', async () => {
    const { unzipSync } = await import('fflate');
    const zip = zipSync({ 'a/scene_mesh.glb': new Uint8Array([7, 7]) });
    const files = pickCaptureFiles(unzipSync(zip));
    expect('error' in files ? null : files.mesh.length).toBe(2);
  });
});

describe('analyzeMesh', () => {
  const yaw = (17 * Math.PI) / 180;
  const a = analyzeMesh(roomMesh({ yaw, floorY: -1.45, offset: [3, -2] }));
  it('finds the floor and ceiling', () => {
    expect(a.floorY).toBeCloseTo(-1.45, 1);
    expect(a.ceilingY).toBeCloseTo(-1.45 + 2.4, 1);
  });
  it('measures the floor area', () => {
    expect(a.floorAreaM2).toBeGreaterThan(41);
    expect(a.floorAreaM2).toBeLessThan(43);
  });
  it('finds the direction the walls run', () => {
    expect((a.wallYaw * 180) / Math.PI).toBeCloseTo(17, 0);
  });
  it('slices the walls at 1.2 m', () => {
    // Perimeter 28 m at ~5 cm spacing.
    expect(a.wallSlice.length / 4).toBeGreaterThan(450);
  });
});

describe('wall slice normals', () => {
  it('point into the room whichever way the mesh faces', async () => {
    const a = analyzeMesh(roomMesh());
    // Points on the x = 0 wall (room is at x > 0) should face +x.
    let n = 0;
    let ok = 0;
    for (let i = 0; i < a.wallSlice.length / 4; i++) {
      if (Math.abs(a.wallSlice[i * 4]) > 0.01) continue;
      n++;
      if (a.wallSlice[i * 4 + 2] > 0.9) ok++;
    }
    expect(n).toBeGreaterThan(50);
    expect(ok).toBe(n);
  });
});
