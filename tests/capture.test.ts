import { describe, expect, it } from 'vitest';
import { strToU8, zipSync } from 'fflate';
import { analyzeMesh, cameraPositions, detectUp, pickCaptureFiles, rotatePositions, upRotation } from '../src/core/capture';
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

describe('detectUp', () => {
  const yUp = roomMesh({ floorY: 0.03 });
  const transpose = (m: number[]) => [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]];
  for (const up of [
    { axis: 1, sign: 1 },
    { axis: 2, sign: 1 },
    { axis: 2, sign: -1 },
    { axis: 0, sign: 1 },
    { axis: 1, sign: -1 },
  ] as const) {
    it(`finds up along ${up.sign > 0 ? '+' : '-'}${'xyz'[up.axis]}`, () => {
      // Make a mesh whose up is `up`, then check we find it and can turn it back.
      const mesh = rotatePositions(yUp, transpose(upRotation(up)));
      expect(detectUp(mesh)).toEqual(up);
      const back = analyzeMesh(rotatePositions(mesh, upRotation(detectUp(mesh))));
      expect(back.floorY).toBeCloseTo(0.03, 1);
    });
  }
  it('camera heights settle the direction even when the ceiling looks bigger', () => {
    // Z-up room plus a big extra slab at ceiling height: by area alone the ceiling looks like the floor.
    const z = rotatePositions(yUp, transpose(upRotation({ axis: 2, sign: 1 })));
    const extra = new Float32Array([0, 0, 2.43, 0, 9, 2.43, 9, 9, 2.43, 0, 0, 2.43, 9, 9, 2.43, 9, 0, 2.43]);
    const mesh = new Float32Array(z.length + extra.length);
    mesh.set(z);
    mesh.set(extra, z.length);
    expect(detectUp(mesh)).toEqual({ axis: 2, sign: -1 });
    // A standing head ~1.6 m above the real floor says otherwise.
    const cams = new Float32Array([1, 2, 1.63, 2, 1, 1.6, 3, 3, 1.58]);
    expect(detectUp(mesh, cams)).toEqual({ axis: 2, sign: 1 });
  });
  it('reads Windows paths and camera poses', () => {
    const files = pickCaptureFiles({
      'scan\\scene_mesh.glb': new Uint8Array([1]),
      'scan\\capture_info.json': strToU8('{"name":"x"}'),
      'scan\\camera_poses.json': strToU8('{"input_poses":[[[1,0,0,3],[0,1,0,4],[0,0,1,1.6],[0,0,0,1]]]}'),
    });
    if ('error' in files) throw new Error(files.error);
    expect(files.info).toEqual({ name: 'x' });
    const cam = Array.from(cameraPositions(files.cameras)!);
    expect(cam[0]).toBe(3);
    expect(cam[2]).toBeCloseTo(1.6);
  });
});
