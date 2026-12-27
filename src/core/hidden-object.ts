import type { ScanWall } from './scan-walls';

/**
 * Finds the thing a hidden area is meant for inside a photo scan, so the box
 * only has to point at it. A box drawn too big keeps the couch beside the table;
 * one drawn too small or crooked still takes the whole table.
 *
 * The scan's points above the floor go into small cells. Touching cells are one
 * thing. Things mostly inside the box are hidden, the rest stay.
 */
export interface HintBox { x: number; y: number; z: number; width: number; depth: number; height: number; yaw: number }
export interface ScanPoints { count: number; /** xyz per point: x and z across the floor, y up from it. Meters. */ at: Float32Array; opacity: Float32Array; /** Largest radius of each. */ size: Float32Array; /** Which way each flat point faces (xyz), for finding walls. */ facing?: Float32Array; /** The two longest half axes of each (xyz, xyz), so a large flat one fills every cell it covers. */ axes?: Float32Array }
export const CELL = 0.04;
/** Lower than this is floor, rug and cables. */
export const FLOOR_TOP = 0.035;
/** Nearer to a wall than this is the wall. */
export const WALL_SKIN = 0.045;
const REACH = 1;

export interface FoundObject {
  origin: [number, number, number];
  dims: [number, number, number];
  /** 1 in the object's own cells. */
  cells: Uint8Array;
  /** 1 in cells of other things nearby. Specks of haze beside the object are in neither. */
  others: Uint8Array;
  /** 1 in floor columns (z*nx + x) the object stands over, its hollow middle included. */
  foot: Uint8Array;
}
/** Closes the inside of an outline: a scan sees a table's sides, not its middle. */
function closed(line: Uint8Array, nx: number, nz: number): Uint8Array {
  const out = new Uint8Array(line.length), stack: number[] = [];
  for (let x = 0; x < nx; x++) stack.push(x, (nz - 1) * nx + x);
  for (let z = 0; z < nz; z++) stack.push(z * nx, z * nx + nx - 1);
  while (stack.length) {
    const i = stack.pop()!, x = i % nx, z = (i / nx) | 0;
    if (out[i] || line[i]) continue;
    out[i] = 1;
    if (x) stack.push(i - 1);
    if (x < nx - 1) stack.push(i + 1);
    if (z) stack.push(i - nx);
    if (z < nz - 1) stack.push(i + nx);
  }
  return out.map((v) => 1 - v);
}
/** The box itself as the object, for when nothing in it can be told apart. */
export function boxObject(box: HintBox): FoundObject {
  const c = Math.cos(box.yaw), s = Math.sin(box.yaw), half = Math.hypot(box.width, box.depth) / 2 + REACH;
  const origin: [number, number, number] = [box.x - half, FLOOR_TOP, box.y - half];
  const nx = Math.ceil((2 * half) / CELL), nz = nx, ny = Math.ceil(Math.max(0.4, box.z + box.height + 0.6) / CELL);
  const cells = new Uint8Array(nx * ny * nz), foot = new Uint8Array(nx * nz), pad = 0.05;
  for (let i = 0; i < nx * nz; i++) {
    const dx = origin[0] + ((i % nx) + 0.5) * CELL - box.x, dy = origin[2] + (((i / nx) | 0) + 0.5) * CELL - box.y;
    if (Math.abs(dx * c + dy * s) > box.width / 2 + pad || Math.abs(-dx * s + dy * c) > box.depth / 2 + pad) continue;
    foot[i] = 1;
    for (let y = 0; y < ny; y++) {
      const h = origin[1] + (y + 0.5) * CELL;
      if (h >= box.z && h <= box.z + box.height + pad) cells[y * nx * nz + i] = 1;
    }
  }
  return { origin, dims: [nx, ny, nz], cells, others: new Uint8Array(cells.length), foot };
}
/** box in meters, x and y across the floor (y along the points' z), z up. Null when nothing in it stands alone. */
export function findObject(p: ScanPoints, box: HintBox, walls: ScanWall[] = []): FoundObject | null {
  const c = Math.cos(box.yaw), s = Math.sin(box.yaw), half = Math.hypot(box.width, box.depth) / 2 + REACH;
  const origin: [number, number, number] = [box.x - half, FLOOR_TOP, box.y - half];
  const nx = Math.ceil((2 * half) / CELL), nz = nx, ny = Math.ceil(Math.max(0.4, box.z + box.height + 0.6) / CELL), layer = nx * nz;
  const mass = new Float32Array(layer * ny);
  const put = (px: number, py: number, pz: number, m: number) => {
    if (walls.some((w) => px * w.nx + pz * w.nz - w.d < WALL_SKIN)) return;
    const x = Math.floor((px - origin[0]) / CELL), y = Math.floor((py - origin[1]) / CELL), z = Math.floor((pz - origin[2]) / CELL);
    if (x >= 0 && y >= 0 && z >= 0 && x < nx && y < ny && z < nz) mass[y * layer + z * nx + x]! += m;
  };
  for (let i = 0; i < p.count; i++) {
    const o = p.opacity[i]!, r = p.size[i]!, x = p.at[i * 3]!, y = p.at[i * 3 + 1]!, z = p.at[i * 3 + 2]!;
    if (o < 0.25) continue;
    if (r <= 0.15) put(x, y, z, o);
    // A plain panel (a screen) is a few large pieces. Only solid ones count: haze is large too.
    if (!p.axes || r < 0.06 || r > 0.5 || o < 0.8 || Math.hypot(x - box.x, z - box.y) > half * 1.5) continue;
    const e = p.axes, k = i * 6, n = Math.ceil(r / CELL);
    if (Math.hypot(e[k + 3]!, e[k + 4]!, e[k + 5]!) < 0.03) continue;
    for (let a = -n; a <= n; a++) for (let b = -n; b <= n; b++) {
      const u = a / n, v = b / n;
      if (u * u + v * v <= 1) put(x + e[k]! * u + e[k + 3]! * v, y + e[k + 1]! * u + e[k + 4]! * v, z + e[k + 2]! * u + e[k + 5]! * v, 0.4);
    }
  }
  const inside = (x: number, y: number, z: number, pad = 0.02) => {
    const dx = origin[0] + (x + 0.5) * CELL - box.x, dy = origin[2] + (z + 0.5) * CELL - box.y, h = origin[1] + (y + 0.5) * CELL;
    return Math.abs(dx * c + dy * s) <= box.width / 2 + pad && Math.abs(-dx * s + dy * c) <= box.depth / 2 + pad && h >= box.z - pad && h <= box.z + box.height + pad;
  };
  // A box that starts above the floor is for what stands or hangs there, not for what is under it.
  const base = box.z > 0.2 ? Math.floor((box.z - 0.02 - origin[1]) / CELL) * layer : 0;
  const label = new Int32Array(mass.length), cells = new Uint8Array(mass.length), others = new Uint8Array(mass.length), stack: number[] = [];
  const things: { own: number[]; within: number; near: number; span: number; cut: boolean }[] = [];
  let next = 0, boxed = 0, around = 0;
  for (let seed = 0; seed < mass.length; seed++) {
    if (mass[seed]! < 0.4 || label[seed]) continue;
    label[seed] = ++next;
    stack.push(seed);
    const own: number[] = [], lo = [Infinity, Infinity], hi = [-Infinity, -Infinity];
    let within = 0, near = 0, cut = false;
    while (stack.length) {
      const i = stack.pop()!, y = (i / layer) | 0, z = ((i % layer) / nx) | 0, x = i % nx;
      own.push(i);
      if (inside(x, y, z)) within++;
      if (inside(x, y, z, 0.15)) near++;
      if (!x || !z || x === nx - 1 || z === nz - 1) cut = true;
      const u = x * c + z * s, v = -x * s + z * c;
      lo[0] = Math.min(lo[0]!, u); hi[0] = Math.max(hi[0]!, u); lo[1] = Math.min(lo[1]!, v); hi[1] = Math.max(hi[1]!, v);
      for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
        const X = x + dx, Y = y + dy, Z = z + dz;
        if (X < 0 || Y < 0 || Z < 0 || X >= nx || Y >= ny || Z >= nz) continue;
        const j = Y * layer + Z * nx + X;
        if (label[j] || mass[j]! < 0.4 || j < base !== i < base) continue;
        label[j] = next;
        stack.push(j);
      }
    }
    boxed += within;
    around += near;
    // How many times bigger than the box, on its longer-reaching side.
    const span = Math.max(((hi[0]! - lo[0]! + 1) * CELL) / Math.max(0.4, box.width), ((hi[1]! - lo[1]! + 1) * CELL) / Math.max(0.4, box.depth));
    things.push({ own, within, near, span, cut });
  }
  // Mostly in the box; or the main thing in a box that was drawn too small or off to one side.
  // A thing that is only partly in the box and reaches far out of it is cut at the box.
  let mine = things.filter((t) => t.own.length >= 8 && t.within >= 0.55 * t.own.length);
  if (!mine.some((t) => t.within >= 0.3 * boxed)) {
    const main = things.reduce<(typeof things)[number] | undefined>((a, b) => (b.near > (a?.near ?? 0) ? b : a), undefined);
    if (main && !main.cut && main.span <= 2 && main.near >= 0.5 * around && main.near >= 0.2 * main.own.length) mine.push(main);
  }
  // Only a crumb of what fills the box stands by itself: the rest is tied to something bigger.
  if (mine.reduce((n, t) => n + t.within, 0) < 0.25 * boxed) mine = [];
  // Crumbs of a neighbour inside a big box are not the object.
  const most = Math.max(0, ...mine.map((t) => t.own.length));
  mine = mine.filter((t) => t.own.length >= 0.05 * most);
  if (!mine.length) for (const t of things.slice()) {
    if (t.within < 8 || t.within < 0.2 * boxed) continue;
    const at = (i: number) => inside(i % nx, (i / layer) | 0, ((i % layer) / nx) | 0, 0.04), part = { ...t, own: t.own.filter(at) };
    t.own = t.own.filter((i) => !at(i));
    things.push(part);
    mine.push(part);
  }
  if (!mine.length) return null;
  /** How large a set of cells looks from the side: its height times its longest way across. */
  const face = (list: Iterable<number>) => {
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const i of list) [i % nx, (i / layer) | 0, ((i % layer) / nx) | 0].forEach((v, k) => { lo[k] = Math.min(lo[k]!, v); hi[k] = Math.max(hi[k]!, v); });
    return hi[0]! < lo[0]! ? 0 : (hi[1]! - lo[1]! + 1) * (Math.hypot(hi[0]! - lo[0]!, hi[2]! - lo[2]!) + 1);
  };
  // Something else that only touches it (a bin beside a shelf) is cut loose: it stands outside the box and hangs on by a corner.
  for (const t of mine.slice()) {
    const out = new Set(t.own.filter((i) => !inside(i % nx, (i / layer) | 0, ((i % layer) / nx) | 0, 0.06)));
    while (out.size) {
      const first = out.values().next().value!, part = [first], touch = new Set<number>();
      out.delete(first);
      let reach = 0, low = ny;
      for (let k = 0; k < part.length; k++) {
        const i = part[k]!, y = (i / layer) | 0, z = ((i % layer) / nx) | 0, x = i % nx;
        const u = Math.abs((origin[0] + (x + 0.5) * CELL - box.x) * c + (origin[2] + (z + 0.5) * CELL - box.y) * s) - box.width / 2;
        const v = Math.abs(-(origin[0] + (x + 0.5) * CELL - box.x) * s + (origin[2] + (z + 0.5) * CELL - box.y) * c) - box.depth / 2;
        reach = Math.max(reach, u, v);
        low = Math.min(low, y);
        for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
          const X = x + dx, Y = y + dy, Z = z + dz;
          if (X < 0 || Y < 0 || Z < 0 || X >= nx || Y >= ny || Z >= nz) continue;
          const j = Y * layer + Z * nx + X;
          if (label[j] !== label[i]) continue;
          if (out.delete(j)) part.push(j);
          else if (inside(X, Y, Z, 0.06)) touch.add(j);
        }
      }
      if (part.length < 30 || reach < 0.14 || low > 3 || face(touch) > 0.5 * face(part)) continue;
      const loose = new Set(part);
      t.own = t.own.filter((i) => !loose.has(i));
      things.push({ ...t, own: part, within: 0 });
    }
  }
  let foot: Uint8Array = new Uint8Array(layer), top = 0;
  for (const t of mine) for (const i of t.own) { foot[i % layer] = 1; top = Math.max(top, (i / layer) | 0); }
  foot = closed(foot, nx, nz);
  // How far the scan's haze around it reaches.
  const close = foot.slice(), hug = foot.slice(), HAZE = 8, HUG = 3;
  for (let i = 0; i < layer; i++) if (foot[i]) {
    const x = i % nx, z = (i / nx) | 0;
    for (let dz = -HAZE; dz <= HAZE; dz++) for (let dx = -HAZE; dx <= HAZE; dx++)
      if (dx * dx + dz * dz <= HAZE * HAZE && x + dx >= 0 && x + dx < nx && z + dz >= 0 && z + dz < nz) {
        close[(z + dz) * nx + x + dx] = 1;
        if (dx * dx + dz * dz <= HUG * HUG) hug[(z + dz) * nx + x + dx] = 1;
      }
  }
  // Loose bits inside its outline, resting on it or right up against it belong to it.
  for (const t of things) {
    const over = t.own.reduce((n, i) => n + (hug[i % layer] && ((i / layer) | 0) <= top + 3 ? 1 : 0), 0);
    // Specks hanging beside it are too small to be anything.
    // Nor does anything float in mid-air right beside it.
    const floats = t.own.length < 80 && Math.min(...t.own) >= base + 5 * layer;
    const speck = (t.own.length < 16 || floats) && t.own.every((i) => close[i % layer]);
    const own = mine.includes(t) || (over >= 0.7 * t.own.length && t.own.every((i) => i >= base));
    if (own || !speck) for (const i of t.own) (own ? cells : others)[i] = 1;
  }
  return { origin, dims: [nx, ny, nz], cells, others, foot };
}
