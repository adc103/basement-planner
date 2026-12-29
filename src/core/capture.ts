/**
 * Hyperscape capture exports (the ZIP from hyperscape-spz-tools' exporter):
 * picking the files we use, and measuring the room mesh. Pure functions so
 * they can be tested without a headset. Meters, Y up (glTF convention).
 */

export interface CaptureFiles {
  /** scene_mesh.glb: the room mesh. Required. */
  mesh: Uint8Array;
  meshName: string;
  /** The splat model (the photo scan the cut-outs show), when present. */
  spz: Uint8Array | null;
  /** capture_info.json, when present. */
  info: Record<string, unknown> | null;
  /** camera_poses.json, when present (used to tell which way is up). */
  cameras: unknown;
}

/** Pick the files we use out of an unzipped export (any folder depth). */
export function pickCaptureFiles(entries: Record<string, Uint8Array>): CaptureFiles | { error: string } {
  const byBase = new Map<string, [string, Uint8Array]>();
  for (const [path, data] of Object.entries(entries)) {
    // Exports zipped on Windows use backslashes.
    const base = path.split(/[\\/]/).pop()!.toLowerCase();
    if (base && !path.startsWith('__MACOSX')) byBase.set(base, [path, data]);
  }
  const mesh = byBase.get('scene_mesh.glb') ?? [...byBase.entries()].find(([b]) => b.endsWith('.glb'))?.[1];
  if (!mesh) return { error: 'No room mesh (scene_mesh.glb) in that ZIP. Use the export from hyperscape-spz-tools.' };
  const spz = [...byBase.entries()].find(([b]) => b.endsWith('.spz'))?.[1][1] ?? null;
  let info: Record<string, unknown> | null = null;
  const infoFile = byBase.get('capture_info.json');
  // (camera poses are read below)
  if (infoFile) {
    try {
      info = JSON.parse(new TextDecoder().decode(infoFile[1]));
    } catch {
      info = null;
    }
  }
  let cameras: unknown = null;
  const camFile = byBase.get('camera_poses.json');
  if (camFile) {
    try {
      cameras = JSON.parse(new TextDecoder().decode(camFile[1]));
    } catch {
      cameras = null;
    }
  }
  return { mesh: mesh[1], meshName: mesh[0], spz, info, cameras };
}

/** Which way is up in a mesh: an axis (0 x, 1 y, 2 z) and its sign. */
export interface Up {
  axis: 0 | 1 | 2;
  sign: 1 | -1;
}

/**
 * Rotation (row-major 3x3) that turns `up` into +Y, keeping the mesh
 * right-handed. Used for the analysis and to show the mesh the right way up.
 */
export function upRotation(up: Up): number[] {
  const key = `${up.axis}${up.sign}`;
  const m: Record<string, number[]> = {
    '11': [1, 0, 0, 0, 1, 0, 0, 0, 1],
    '1-1': [1, 0, 0, 0, -1, 0, 0, 0, -1],
    '21': [1, 0, 0, 0, 0, 1, 0, -1, 0],
    '2-1': [1, 0, 0, 0, 0, -1, 0, 1, 0],
    '01': [0, -1, 0, 1, 0, 0, 0, 0, 1],
    '0-1': [0, 1, 0, -1, 0, 0, 0, 0, 1],
  };
  return m[key];
}

/** One mesh of a loaded glTF: its vertex positions (x, y, z), triangle index if any, and world matrix (column-major 4x4). */
export interface MeshPart {
  positions: Float32Array;
  index: Uint32Array | Uint16Array | null;
  matrix: number[];
}

/** World-space triangle corners (x, y, z, three per triangle) from mesh parts. */
export function flattenTriangles(parts: MeshPart[]): Float32Array {
  let corners = 0;
  for (const p of parts) corners += p.index ? p.index.length : p.positions.length / 3;
  const out = new Float32Array(corners * 3);
  let k = 0;
  for (const { positions: pos, index, matrix: m } of parts) {
    const count = index ? index.length : pos.length / 3;
    for (let i = 0; i < count; i++) {
      const v = (index ? index[i]! : i) * 3;
      const x = pos[v]!, y = pos[v + 1]!, z = pos[v + 2]!;
      out[k++] = m[0]! * x + m[4]! * y + m[8]! * z + m[12]!;
      out[k++] = m[1]! * x + m[5]! * y + m[9]! * z + m[13]!;
      out[k++] = m[2]! * x + m[6]! * y + m[10]! * z + m[14]!;
    }
  }
  return out;
}

export function rotatePositions(p: Float32Array, m: number[]): Float32Array {
  const out = new Float32Array(p.length);
  for (let i = 0; i < p.length; i += 3) {
    const x = p[i];
    const y = p[i + 1];
    const z = p[i + 2];
    out[i] = m[0] * x + m[1] * y + m[2] * z;
    out[i + 1] = m[3] * x + m[4] * y + m[5] * z;
    out[i + 2] = m[6] * x + m[7] * y + m[8] * z;
  }
  return out;
}

/**
 * Find which way is up: the axis with the biggest pair of opposite flat
 * levels a room-height apart (floor and ceiling). The floor is the bigger,
 * more complete one. When the capture's camera positions are known (a
 * standing head is ~1.6 m above the floor), they settle the direction.
 */
export function detectUp(positions: Float32Array, cameras: Float32Array | null = null): Up {
  const n = Math.floor(positions.length / 9);
  const levels = [0, 1, 2].map(() => ({ plus: new Map<number, number>(), minus: new Map<number, number>() }));
  for (let i = 0; i < n; i++) {
    const o = i * 9;
    const bx = positions[o + 3] - positions[o], by = positions[o + 4] - positions[o + 1], bz = positions[o + 5] - positions[o + 2];
    const cx = positions[o + 6] - positions[o], cy = positions[o + 7] - positions[o + 1], cz = positions[o + 8] - positions[o + 2];
    const nv = [by * cz - bz * cy, bz * cx - bx * cz, bx * cy - by * cx];
    const len = Math.hypot(nv[0], nv[1], nv[2]);
    if (!len) continue;
    for (let a = 0; a < 3; a++) {
      const d = nv[a] / len;
      if (Math.abs(d) < 0.9) continue;
      const level = Math.round(((positions[o + a] + positions[o + 3 + a] + positions[o + 6 + a]) / 3) / BIN);
      const map = d > 0 ? levels[a].plus : levels[a].minus;
      map.set(level, (map.get(level) ?? 0) + len / 2);
    }
  }
  let best: { axis: 0 | 1 | 2; score: number; floor: number; ceiling: number } | null = null;
  for (const a of [0, 1, 2] as const) {
    const p = peakWithArea(levels[a].plus);
    const m = peakWithArea(levels[a].minus);
    if (!p || !m) continue;
    // Floor and ceiling are two separate levels a room-height apart.
    if (Math.abs(p.level - m.level) * BIN < 1.5) continue;
    const score = Math.min(p.area, m.area) + 0.25 * Math.max(p.area, m.area);
    // The floor is the bigger, more complete level (ceilings break up around joists and ducts).
    const [floor, ceiling] = p.area >= m.area ? [p.level, m.level] : [m.level, p.level];
    if (!best || score > best.score) best = { axis: a, score, floor: floor * BIN, ceiling: ceiling * BIN };
  }
  if (!best) return { axis: 1, sign: 1 };
  let sign: 1 | -1 = best.ceiling > best.floor ? 1 : -1;
  if (cameras && cameras.length >= 3) {
    const hs: number[] = [];
    for (let i = best.axis; i < cameras.length; i += 3) hs.push(cameras[i]);
    hs.sort((x, y) => x - y);
    const head = hs[Math.floor(hs.length / 2)];
    const lo = Math.min(best.floor, best.ceiling);
    const hi = Math.max(best.floor, best.ceiling);
    // Up is the direction in which the head sits about 1.6 m above the floor.
    sign = Math.abs(head - lo - 1.6) <= Math.abs(hi - head - 1.6) ? 1 : -1;
  }
  return { axis: best.axis, sign };
}

function peakWithArea(bins: Map<number, number>): { level: number; area: number } | null {
  let best: { level: number; area: number } | null = null;
  for (const [k, v] of bins) {
    const s = v + (bins.get(k - 1) ?? 0) + (bins.get(k + 1) ?? 0);
    if (!best || s > best.area) best = { level: k, area: s };
  }
  return best;
}

/** Camera positions (x, y, z) from camera_poses.json (4x4 camera-to-world rows), if readable. */
export function cameraPositions(json: unknown): Float32Array | null {
  const poses = (json as { input_poses?: unknown })?.input_poses;
  if (!Array.isArray(poses)) return null;
  const out: number[] = [];
  for (const m of poses) {
    if (Array.isArray(m) && m.length >= 3 && m.every((r) => Array.isArray(r) && r.length >= 4)) out.push(m[0][3], m[1][3], m[2][3]);
  }
  return out.length ? new Float32Array(out) : null;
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
  /**
   * The same just under the ceiling, a few heights together, where furniture and doorways don't break the
   * walls up and the header over an opening still shows. Null when the scan has no ceiling (or too low a one). What tracing a wall follows.
   */
  upperSlice: Float32Array | null;
  /** Everything in the scan at each height from the floor up, x and z per point: where a wall is open. */
  rows: ScanRow[];
  /** Flat sheets a scanner closes the edge of the scan with, where it never saw a wall: nx, nz, offset each. */
  sheets: [number, number, number][];
}

export interface ScanRow {
  /** Height above the floor, meters. */
  y: number;
  /** Two numbers per point. */
  points: Float32Array;
}

const SLICE_ABOVE_FLOOR = 1.2;
/** The upper slices sit this far under the ceiling, and are only taken this high off the floor. */
const SLICES_UNDER_CEILING = [0.1, 0.25, 0.4];
const UPPER_SLICE_MIN = 1.8;
const ROW_FROM = 0.15;
const ROW_STEP = 0.1;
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
  const floorPeak = peak(up, min[1]) ?? min[1];
  const above = new Map([...down].filter(([k]) => k * BIN > floorPeak + 1.5));
  const ceilingPeak = peak(above, null);
  // Refine each level to the area-weighted height of the faces near it (bins are 2 cm).
  const refine = (level: number, wantUp: boolean): number => {
    let sum = 0;
    let w = 0;
    for (let i = 0; i < n; i++) {
      const t = tri(i);
      if ((wantUp ? t.ny < 0.9 : t.ny > -0.9) || Math.abs(t.y - level) > 0.04) continue;
      sum += t.y * t.area;
      w += t.area;
    }
    return w ? sum / w : level;
  };
  const floorY = refine(floorPeak, true);
  const ceilingY = ceilingPeak === null ? null : refine(ceilingPeak, false);

  // Floor area: occupied 10 cm cells of upward faces near the floor.
  const cells = new Set<number>();
  const cell = 0.1;
  for (let i = 0; i < n; i++) {
    const t = tri(i);
    if (t.ny < 0.9 || Math.abs(t.y - floorY) > 0.06) continue;
    rasterize(positions, i, cell, cells);
  }

  const sliceAt = (sliceY: number, steepest = 0.3): Float32Array => {
  const slice: number[] = [];
  for (let i = 0; i < n; i++) {
    const t = tri(i);
    if (Math.abs(t.ny) > steepest) continue;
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
  return new Float32Array(slice);
  };
  const top = ceilingY === null ? 0 : ceilingY - floorY;
  const upper = SLICES_UNDER_CEILING.map((d) => top - d).filter((y) => y >= UPPER_SLICE_MIN).map((y) => sliceAt(floorY + y));
  const rows: ScanRow[] = [];
  for (let y = ROW_FROM; y < (top || 2.1) - 0.05; y += ROW_STEP)
    rows.push({ y, points: sliceAt(floorY + y, 1).filter((_, i) => i % 4 < 2) });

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

  return { triangles: n, min, max, floorY, ceilingY, floorAreaM2: cells.size * cell * cell, wallYaw, wallSlice: sliceAt(floorY + SLICE_ABOVE_FLOOR),
    upperSlice: upper.length ? joined(upper) : null, rows, sheets: closingSheets(positions, n) };
}

function joined(parts: Float32Array[]): Float32Array {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/**
 * Hyperscape closes the outside of its room mesh with big flat sheets from one wall end to the next. They are
 * not walls: a real one is a fine, bumpy mesh. A sheet is upright, made of triangles far bigger than the rest,
 * and has the whole scan on one side.
 */
export function closingSheets(positions: Float32Array, n = Math.floor(positions.length / 9)): [number, number, number][] {
  const longest = new Float32Array(n);
  for (let i = 0; i < n; i++)
    for (let k = 0; k < 3; k++) {
      const p = i * 9 + k * 3, q = i * 9 + ((k + 1) % 3) * 3;
      longest[i] = Math.max(longest[i]!, Math.hypot(positions[q]! - positions[p]!, positions[q + 1]! - positions[p + 1]!, positions[q + 2]! - positions[p + 2]!));
    }
  const usual = [...longest].sort((a, b) => a - b)[Math.floor(n / 2)] ?? 0;
  const big = Math.max(0.3, usual * 4);
  const sheets: { plane: [number, number, number]; area: number }[] = [];
  for (let i = 0; i < n; i++) {
    if (longest[i]! < big) continue;
    const o = i * 9;
    const ax = positions[o]!, ay = positions[o + 1]!, az = positions[o + 2]!;
    const bx = positions[o + 3]! - ax, by = positions[o + 4]! - ay, bz = positions[o + 5]! - az;
    const cx = positions[o + 6]! - ax, cy = positions[o + 7]! - ay, cz = positions[o + 8]! - az;
    const x = by * cz - bz * cy, y = bz * cx - bx * cz, z = bx * cy - by * cx, len = Math.hypot(x, y, z), flat = Math.hypot(x, z);
    if (!len || Math.abs(y) / len > 0.05) continue;
    const nx = x / flat, nz = z / flat, d = nx * ax + nz * az;
    const same = sheets.find(({ plane: [px, pz, pd] }) => {
      const dot = px * nx + pz * nz;
      return Math.abs(dot) > 0.9995 && Math.abs(pd - Math.sign(dot) * d) < 0.03;
    });
    if (same) same.area += len / 2;
    else sheets.push({ plane: [nx, nz, d], area: len / 2 });
  }
  return sheets.filter(({ plane: [nx, nz, d], area }) => {
    if (area < 0.5) return false;
    let front = 0, behind = 0;
    for (let i = 0; i < n * 9; i += 3) {
      const off = nx * positions[i]! + nz * positions[i + 2]! - d;
      if (off > 0.03) front++;
      else if (off < -0.03) behind++;
    }
    return Math.min(front, behind) <= n * 3 * 0.001;
  }).map((s) => s.plane);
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

/**
 * Just the walls of a (Y-up) room mesh, for showing it while lining it up:
 * near-vertical faces between 10 cm above the floor and 10 cm under the
 * ceiling. Furniture tops, floor and ceiling clutter are left out.
 */
export function wallFaces(positions: Float32Array, floorY: number, ceilingY: number | null): Float32Array {
  const top = (ceilingY ?? floorY + 2.4) - 0.1;
  const out: number[] = [];
  for (let o = 0; o + 9 <= positions.length; o += 9) {
    const ay = positions[o + 1];
    const by = positions[o + 4];
    const cy = positions[o + 7];
    const y = (ay + by + cy) / 3;
    if (y < floorY + 0.1 || y > top) continue;
    const bx = positions[o + 3] - positions[o], bY = by - ay, bz = positions[o + 5] - positions[o + 2];
    const cx = positions[o + 6] - positions[o], cY = cy - ay, cz = positions[o + 8] - positions[o + 2];
    const nx = bY * cz - bz * cY;
    const ny = bz * cx - bx * cz;
    const nz = bx * cY - bY * cx;
    const len = Math.hypot(nx, ny, nz);
    if (!len || Math.abs(ny / len) > 0.3) continue;
    for (let k = 0; k < 9; k++) out.push(positions[o + k]);
  }
  return new Float32Array(out);
}
