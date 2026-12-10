import { Box3, BufferAttribute, BufferGeometry, Sphere, Vector3, type Mesh, type LineSegments, type Line } from '@iwsdk/core';

/**
 * Update positions of geometry that changes every frame (previews, guides,
 * highlights) without leaking GPU memory. Replacing a geometry's attribute
 * leaves the old GPU buffer allocated until the geometry is disposed, so a
 * new buffer per frame quietly fills video memory over a session. This reuses
 * one buffer, growing it (and disposing the old geometry) only when needed.
 */
export function setPositions(obj: Mesh | LineSegments | Line, positions: ArrayLike<number>, normals = false): void {
  const count = positions.length / 3;
  let geo = obj.geometry as BufferGeometry;
  let attr = geo.getAttribute('position') as BufferAttribute | undefined;
  const oldDistance=geo.getAttribute('lineDistance');
  if (!attr || attr.array.length < positions.length || (oldDistance && oldDistance.array.length < count)) {
    const vertices = Math.max(22, attr?.count??0, 1 << Math.ceil(Math.log2(Math.max(1, count))));
    const capacity = vertices * 3;
    const next = new BufferGeometry();
    attr = new BufferAttribute(new Float32Array(capacity), 3);
    attr.setUsage(35048); // DYNAMIC_DRAW
    next.setAttribute('position', attr);
    if (oldDistance) {
      const distance=new Float32Array(vertices);
      for(let i=0;i<Math.min(oldDistance.count,vertices);i++)distance[i]=oldDistance.getX(i);
      next.setAttribute('lineDistance',new BufferAttribute(distance,1).setUsage(35048));
    }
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

/** Reserve the full active-preview capacity at initialization. */
export function reservePositions(obj: Mesh | LineSegments | Line, vertices: number, dashed = false): void {
  const geo = obj.geometry;
  geo.setAttribute('position', new BufferAttribute(new Float32Array(vertices * 3), 3).setUsage(35048));
  if (dashed) geo.setAttribute('lineDistance', new BufferAttribute(new Float32Array(vertices), 1).setUsage(35048));
  geo.boundingSphere = new Sphere();
  geo.setDrawRange(0, 0);
}

/** Dashed LineSegments distances, written to a persistent attribute. */
export function updateDashDistances(obj: LineSegments): void {
  const geo = obj.geometry;
  const pos = geo.getAttribute('position');
  const attr = geo.getAttribute('lineDistance');
  let distance = 0;
  for (let i = 0; i + 1 < geo.drawRange.count; i += 2) {
    attr.setX(i, distance);
    distance += Math.hypot(pos.getX(i+1)-pos.getX(i),pos.getY(i+1)-pos.getY(i),pos.getZ(i+1)-pos.getZ(i));
    attr.setX(i+1,distance);
  }
  attr.needsUpdate = true;
}
