// Writes public/test/capture-fixture.zip: a synthetic Hyperscape export
// (scene_mesh.glb of an L-shaped room turned 17 degrees, a stand-in .spz,
// capture_info.json) for emulator scenarios. Run: node scripts/make-capture-fixture.mjs
import { mkdirSync, writeFileSync } from 'node:fs';
import { strToU8, zipSync } from 'fflate';
import { roomMesh } from './fixtures/room-mesh.mjs';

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

const mesh = glb(roomMesh({ yaw: (17 * Math.PI) / 180, floorY: -1.45, offset: [3, -2] }));
const zip = zipSync({
  'fixture_scan/scene_mesh.glb': mesh,
  'fixture_scan/123.spz': strToU8('NGSP stand-in, not a real splat'),
  'fixture_scan/capture_info.json': strToU8(JSON.stringify({ name: 'Test basement' })),
});
mkdirSync('public/test', { recursive: true });
writeFileSync('public/test/capture-fixture.zip', zip);
console.log(`public/test/capture-fixture.zip: ${zip.length} bytes`);
