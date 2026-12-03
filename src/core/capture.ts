/**
 * Hyperscape capture exports (the ZIP from hyperscape-spz-tools' exporter):
 * picking the files we use, and measuring the room mesh. Pure functions so
 * they can be tested without a headset. Meters, Y up (glTF convention).
 */

export interface CaptureFiles {
  /** scene_mesh.glb: the room mesh. Required. */
  mesh: Uint8Array;
  meshName: string;
  /** The splat model (kept for later; nothing renders it yet). */
  spz: Uint8Array | null;
  /** capture_info.json, when present. */
  info: Record<string, unknown> | null;
}

/** Pick the files we use out of an unzipped export (any folder depth). */
export function pickCaptureFiles(entries: Record<string, Uint8Array>): CaptureFiles | { error: string } {
  const byBase = new Map<string, [string, Uint8Array]>();
  for (const [path, data] of Object.entries(entries)) {
    const base = path.split('/').pop()!.toLowerCase();
    if (base && !path.startsWith('__MACOSX')) byBase.set(base, [path, data]);
  }
  const mesh = byBase.get('scene_mesh.glb') ?? [...byBase.entries()].find(([b]) => b.endsWith('.glb'))?.[1];
  if (!mesh) return { error: 'No room mesh (scene_mesh.glb) in that ZIP. Use the export from hyperscape-spz-tools.' };
  const spz = [...byBase.entries()].find(([b]) => b.endsWith('.spz'))?.[1][1] ?? null;
  let info: Record<string, unknown> | null = null;
  const infoFile = byBase.get('capture_info.json');
  if (infoFile) {
    try {
      info = JSON.parse(new TextDecoder().decode(infoFile[1]));
    } catch {
      info = null;
    }
  }
  return { mesh: mesh[1], meshName: mesh[0], spz, info };
}

export interface MeshAnalysis {
  triangles: number;
  min: [number, number, number];
  max: [number, number, number];
  /** Height of the floor (the biggest upward-facing level). */
  floorY: number;
  /** Height of the ceiling (the biggest downward-facing level above the floor), if scanned. */
  ceilingY: number | null;
  /** Scanned floor area, square meters (10 cm cells). */
  floorAreaM2: number;
  /** Direction the walls run, radians in [0, PI/2): the room's square-ness axis. */
  wallYaw: number;
  /**
   * Points along the walls, sliced 1.2 m above the floor: x, z, normal x,
   * normal z per point, every ~5 cm. What alignment fits to.
   */
  wallSlice: Float32Array;
}

const SLICE_ABOVE_FLOOR = 1.2;
const SLICE_STEP = 0.05;
const BIN = 0.02;

/**
 * Measure a room mesh: floor and ceiling heights, floor area, wall direction
 * and a horizontal slice through the walls. `positions` holds triangle
 * corners (x, y, z) in world meters, three per triangle (non-indexed).
 */
export function analyzeMesh(positions: Float32Array): MeshAnalysis {
  const n = Math.floor(positions.length / 9);
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < n * 9; i += 3)
    for (let k = 0; k < 3; k++) {
      min[k] = Math.min(min[k], positions[i + k]);
      max[k] = Math.max(max[k], positions[i + k]);
    }
  const up = new Map<number, number>();
  const down = new Map<number, number>();
  const yawBins = new Float64Array(90);
  const tri = (i: number) => {
    const o = i * 9;
    const ax = positions[o], ay = positions[o + 1], az = positions[o + 2];
    const bx = positions[o + 3] - ax, by = positions[o + 4] - ay, bz = positions[o + 5] - az;
    const cx = positions[o + 6] - ax, cy = positions[o + 7] - ay, cz = positions[o + 8] - az;
    const nx = by * cz - bz * cy;
    const ny = bz * cx - bx * cz;
    const nz = bx * cy - by * cx;
    const len = Math.hypot(nx, ny, nz);
    return { area: len / 2, nx: nx / (len || 1), ny: ny / (len || 1), nz: nz / (len || 1), y: (ay * 3 + by + cy) / 3 };
  };
  for (let i = 0; i < n; i++) {
    const t = tri(i);
    if (t.area <= 0) continue;
    const key = Math.round(t.y / BIN);
    if (t.ny > 0.9) up.set(key, (up.get(key) ?? 0) + t.area);
    else if (t.ny < -0.9) down.set(key, (down.get(key) ?? 0) + t.area);
    else if (Math.abs(t.ny) < 0.3) {
      // Wall direction, folded into a quarter turn (walls at right angles agree).
      const deg = ((Math.atan2(t.nz, t.nx) * 180) / Math.PI + 360) % 90;
      yawBins[Math.floor(deg) % 90] += t.area;
    }
  }
  const floorY = peak(up, min[1]) ?? min[1];
  const above = new Map([...down].filter(([k]) => k * BIN > floorY + 1.5));
  const ceilingY = peak(above, null);

  // Floor area: occupied 10 cm cells of upward faces near the floor.
  const cells = new Set<number>();
  const cell = 0.1;
  for (let i = 0; i < n; i++) {
    const t = tri(i);
    if (t.ny < 0.9 || Math.abs(t.y - floorY) > 0.06) continue;
    rasterize(positions, i, cell, cells);
  }

  // Wall slice.
  const sliceY = floorY + SLICE_ABOVE_FLOOR;
  const slice: number[] = [];
  for (let i = 0; i < n; i++) {
    const t = tri(i);
    if (Math.abs(t.ny) > 0.3) continue;
    const seg = sliceTriangle(positions, i, sliceY);
    if (!seg) continue;
    const [x0, z0, x1, z1] = seg;
    const len = Math.hypot(x1 - x0, z1 - z0);
    const nl = Math.hypot(t.nx, t.nz) || 1;
    const steps = Math.max(1, Math.round(len / SLICE_STEP));
    // Point the normal into the room: toward the side with scanned floor
    // (meshes can face either way; the floor tells us where the room is).
    let nx = t.nx / nl;
    let nz = t.nz / nl;
    const mx = (x0 + x1) / 2;
    const mz = (z0 + z1) / 2;
    const ahead = floorNear(cells, cell, mx + nx * 0.3, mz + nz * 0.3);
    const behind = floorNear(cells, cell, mx - nx * 0.3, mz - nz * 0.3);
    if (behind && !ahead) {
      nx = -nx;
      nz = -nz;
    }
    for (let s = 0; s < steps; s++) {
      const f = (s + 0.5) / steps;
      slice.push(x0 + (x1 - x0) * f, z0 + (z1 - z0) * f, nx, nz);
    }
  }

  // Smoothed peak of the wall-direction histogram.
  let best = 0;
  let bestV = -1;
  for (let d = 0; d < 90; d++) {
    const v = yawBins[(d + 89) % 90] * 0.5 + yawBins[d] + yawBins[(d + 1) % 90] * 0.5;
    if (v > bestV) {
      bestV = v;
      best = d;
    }
  }
  const w = [yawBins[(best + 89) % 90], yawBins[best], yawBins[(best + 1) % 90]];
  const offset = (w[2] - w[0]) / (w[0] + w[1] + w[2] || 1);
  const wallYaw = ((((best + 0.5 + offset) % 90) + 90) % 90) * (Math.PI / 180);

  return { triangles: n, min, max, floorY, ceilingY, floorAreaM2: cells.size * cell * cell, wallYaw, wallSlice: new Float32Array(slice) };
}

/** Is there scanned floor within a cell of (x, z)? */
function floorNear(cells: Set<number>, cell: number, x: number, z: number): boolean {
  const cx = Math.floor(x / cell);
  const cz = Math.floor(z / cell);
  for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) if (cells.has((cx + dx) * 100003 + cz + dz)) return true;
  return false;
}

function peak(bins: Map<number, number>, fallback: number | null): number | null {
  let bestK: number | null = null;
  let bestV = 0;
  for (const [k, v] of bins) {
    // Merge neighbours so a slightly uneven floor counts as one level.
    const s = v + (bins.get(k - 1) ?? 0) + (bins.get(k + 1) ?? 0);
    if (s > bestV) {
      bestV = s;
      bestK = k;
    }
  }
  return bestK === null ? fallback : bestK * BIN;
}

/** Mark the grid cells a triangle covers (its x/z footprint), sampled. */
function rasterize(p: Float32Array, i: number, cell: number, out: Set<number>): void {
  const o = i * 9;
  const ax = p[o], az = p[o + 2], bx = p[o + 3], bz = p[o + 5], cx = p[o + 6], cz = p[o + 8];
  const x0 = Math.min(ax, bx, cx), x1 = Math.max(ax, bx, cx);
  const z0 = Math.min(az, bz, cz), z1 = Math.max(az, bz, cz);
  const d = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz);
  if (Math.abs(d) < 1e-12) return;
  for (let x = Math.floor(x0 / cell); x <= Math.floor(x1 / cell); x++)
    for (let z = Math.floor(z0 / cell); z <= Math.floor(z1 / cell); z++) {
      const px = (x + 0.5) * cell;
      const pz = (z + 0.5) * cell;
      const l1 = ((bz - cz) * (px - cx) + (cx - bx) * (pz - cz)) / d;
      const l2 = ((cz - az) * (px - cx) + (ax - cx) * (pz - cz)) / d;
      if (l1 >= 0 && l2 >= 0 && l1 + l2 <= 1) out.add(x * 100003 + z);
    }
}

/** Where a triangle crosses the height y: a segment [x0, z0, x1, z1], or null. */
function sliceTriangle(p: Float32Array, i: number, y: number): [number, number, number, number] | null {
  const o = i * 9;
  const pts: number[] = [];
  for (let e = 0; e < 3; e++) {
    const a = o + e * 3;
    const b = o + ((e + 1) % 3) * 3;
    const ya = p[a + 1] - y;
    const yb = p[b + 1] - y;
    if ((ya < 0 && yb >= 0) || (yb < 0 && ya >= 0)) {
      const t = ya / (ya - yb);
      pts.push(p[a] + (p[b] - p[a]) * t, p[a + 2] + (p[b + 2] - p[a + 2]) * t);
    }
  }
  return pts.length >= 4 ? [pts[0], pts[1], pts[2], pts[3]] : null;
}
