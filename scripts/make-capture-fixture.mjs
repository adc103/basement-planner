// Writes public/test/capture-fixture.zip: a synthetic Hyperscape export
// (scene_mesh.glb of an L-shaped room turned 17 degrees, a small real .spz in
// the same frame, capture_info.json) for emulator scenarios. Run: node scripts/make-capture-fixture.mjs
import { mkdirSync, writeFileSync } from 'node:fs';
import { gzipSync, strToU8, zipSync } from 'fflate';
import { outlineRoomMesh, roomMesh, roomSplats } from './fixtures/room-mesh.mjs';

function glb(positions) {
  const bin = Buffer.from(positions.buffer, positions.byteOffset, positions.byteLength);
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i += 3)
    for (let k = 0; k < 3; k++) {
      min[k] = Math.min(min[k], positions[i + k]);
      max[k] = Math.max(max[k], positions[i + k]);
    }
  const json = {
    asset: { version: '2.0', generator: 'basement-planner fixture' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, name: 'scene_mesh' }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    accessors: [{ bufferView: 0, componentType: 5126, count: positions.length / 3, type: 'VEC3', min, max }],
    bufferViews: [{ buffer: 0, byteLength: bin.length }],
    buffers: [{ byteLength: bin.length }],
  };
  let jsonBuf = Buffer.from(JSON.stringify(json));
  if (jsonBuf.length % 4) jsonBuf = Buffer.concat([jsonBuf, Buffer.alloc(4 - (jsonBuf.length % 4), 0x20)]);
  const binPad = bin.length % 4 ? Buffer.concat([bin, Buffer.alloc(4 - (bin.length % 4))]) : bin;
  const header = Buffer.alloc(12);
  header.writeUInt32LE(0x46546c67, 0);
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(12 + 8 + jsonBuf.length + 8 + binPad.length, 8);
  const chunk = (buf, type) => {
    const h = Buffer.alloc(8);
    h.writeUInt32LE(buf.length, 0);
    h.writeUInt32LE(type, 4);
    return Buffer.concat([h, buf]);
  };
  return new Uint8Array(Buffer.concat([header, chunk(jsonBuf, 0x4e4f534a), chunk(binPad, 0x004e4942)]));
}

/**
 * Hyperscape's SPZ: gzip of a 16-byte "NGSP" v2 header with flags 0x0C, then
 * positions (24-bit fixed point), alphas, colours, log scales and axis-angle
 * rotations (byte = (angle + pi) * 255 / 2pi; 128 is no turn). No SH (degree 0).
 */
function spz(splats) {
  const n = splats.length;
  const FRAC = 12;
  const head = Buffer.alloc(16);
  head.writeUInt32LE(0x5053474e, 0); // "NGSP"
  head.writeUInt32LE(2, 4);
  head.writeUInt32LE(n, 8);
  head.writeUInt8(0, 12); // SH degree
  head.writeUInt8(FRAC, 13);
  head.writeUInt8(0x0c, 14); // Hyperscape: axis-angle rotation, planar YUV colour detail
  const pos = Buffer.alloc(n * 9);
  const alpha = Buffer.alloc(n);
  const color = Buffer.alloc(n * 3);
  const scale = Buffer.alloc(n * 3);
  const rot = Buffer.alloc(n * 3, 128);
  const u8 = (v) => Math.max(0, Math.min(255, Math.round(v)));
  splats.forEach((sp, i) => {
    for (let k = 0; k < 3; k++) {
      const v = Math.round(sp.p[k] * (1 << FRAC)) & 0xffffff;
      pos[i * 9 + k * 3] = v & 0xff;
      pos[i * 9 + k * 3 + 1] = (v >> 8) & 0xff;
      pos[i * 9 + k * 3 + 2] = (v >> 16) & 0xff;
      // Colour is the SH DC term: rgb = 0.5 + 0.28209 * dc.
      color[i * 3 + k] = u8(((sp.rgb[k] - 0.5) / 0.28209) * 0.15 * 255 + 127.5);
      scale[i * 3 + k] = u8((Math.log(sp.s[k]) + 10) * 16);
    }
    alpha[i] = u8(sp.a * 255);
  });
  return gzipSync(new Uint8Array(Buffer.concat([head, pos, alpha, color, scale, rot])));
}

const place = { yaw: (17 * Math.PI) / 180, floorY: -1.45, offset: [3, -2] };
// The see-through extras (a thick long wall with a cyan back face, a yellow
// frame on it, an orange cabinet in the room) let tests check that a cut shows
// only what lies beyond the whole wall.
const fixturePlace = { ...place, seeThrough: true };
const mesh = glb(roomMesh(fixturePlace));
const zip = zipSync({
  'fixture_scan/scene_mesh.glb': mesh,
  'fixture_scan/123.spz': spz(roomSplats(fixturePlace)),
  'fixture_scan/capture_info.json': strToU8(JSON.stringify({ name: 'Test basement' })),
});
mkdirSync('public/test', { recursive: true });
writeFileSync('public/test/capture-fixture.zip', zip);
console.log(`public/test/capture-fixture.zip: ${zip.length} bytes`);

// A scan of the emulator's own room (its Space Setup walls, a 5 x 5.8 m
// rectangle), turned 23 degrees and moved, for testing Auto-align and finding
// walls and doors from the scan. A 0.9 m doorway in the far wall (z = -3.4)
// from x = 0.5 to 1.4. Mesh only.
export const EMULATOR_ROOM_POSE = { yaw: 0.4, x: 1.5, y: -0.8 };
const emulatorRoom = [[-2.5, -3.4], [2.5, -3.4], [2.5, 2.4], [-2.5, 2.4]];
const roomZip = zipSync({
  'room_scan/scene_mesh.glb': glb(outlineRoomMesh(emulatorRoom, EMULATOR_ROOM_POSE, -1.45, 2.4, { edge: 0, from: 3.0, to: 3.9 })),
  'room_scan/capture_info.json': strToU8(JSON.stringify({ name: 'Emulator room' })),
});
writeFileSync('public/test/capture-room.zip', roomZip);
console.log(`public/test/capture-room.zip: ${roomZip.length} bytes`);
