import { Box3, BufferAttribute, BufferGeometry, Sphere, Vector3, type Mesh, type LineSegments, type Line } from '@iwsdk/core';

/**
 * Update positions of geometry that changes every frame (previews, guides,
 * highlights) without leaking GPU memory. Replacing a geometry's attribute
 * leaves the old GPU buffer allocated until the geometry is disposed, so a
 * new buffer per frame quietly fills video memory over a session. This reuses
 * one buffer, growing it (and disposing the old geometry) only when needed.
 */
export function setPositions(obj: Mesh | LineSegments | Line, positions: Float32Array, normals = false): void {
  const count = positions.length / 3;
  let geo = obj.geometry as BufferGeometry;
  let attr = geo.getAttribute('position') as BufferAttribute | undefined;
  if (!attr || attr.array.length < positions.length) {
    const capacity = Math.max(64, 1 << Math.ceil(Math.log2(Math.max(1, positions.length))));
    const next = new BufferGeometry();
    attr = new BufferAttribute(new Float32Array(capacity), 3);
    attr.setUsage(35048); // DYNAMIC_DRAW
    next.setAttribute('position', attr);
    geo.dispose();
    obj.geometry = next;
    geo = next;
  }
  (attr.array as Float32Array).set(positions);
  attr.needsUpdate = true;
  geo.setDrawRange(0, count);
  if (normals) {
    geo.deleteAttribute('normal');
    geo.computeVertexNormals();
  }
  // Bounds of the drawn part only (the rest of the buffer is spare capacity).
  const sphere = geo.boundingSphere ?? new Sphere();
  box.makeEmpty();
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i];
    const y = positions[i + 1];
    const z = positions[i + 2];
    if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) box.expandByPoint(v.set(x, y, z));
  }
  if (box.isEmpty()) sphere.set(v.set(0, 0, 0), 0);
  else box.getBoundingSphere(sphere);
  geo.boundingSphere = sphere;
}

const box = new Box3();
const v = new Vector3();
