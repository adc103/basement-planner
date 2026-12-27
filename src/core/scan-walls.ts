import type { HintBox, ScanPoints } from './hidden-object';

/** An upright flat surface beside a hidden area: points with x*nx + z*nz = d. The normal faces the box. */
export interface ScanWall { nx: number; nz: number; d: number }

const REACH = 1, LOW = 0.9, HIGH = 2.3, TURN = 2, SLIDE = 0.02, PATCH = 0.1;

/**
 * Finds the walls (up to two) a box stands against. A scan covers a wall with flat points that each
 * know which way they face, a few large ones on plain paint and many small ones on a pattern, so
 * they vote by area. Walls the plan already knows about are tried first and need less of them to show:
 * they only settle onto the scan, which can be lined up an inch or two off.
 */
export function findWalls(p: ScanPoints, box: HintBox, known: readonly ScanWall[] = []): ScanWall[] {
  // What is right at the box's sides may still be the thing itself, so that is only looked at when nothing else shows a wall.
  const clear = look(p, box, 0.08, known);
  return clear.length ? clear : look(p, box, 0, known);
}

function look(p: ScanPoints, box: HintBox, pad: number, known: readonly ScanWall[]): ScanWall[] {
  if (!p.facing) return [];
  const c = Math.cos(box.yaw), s = Math.sin(box.yaw), half = Math.hypot(box.width, box.depth) / 2 + REACH;
  const flat: { x: number; y: number; z: number; nx: number; nz: number; r: number }[] = [];
  for (let i = 0; i < p.count; i++) {
    const x = p.at[i * 3]! - box.x, y = p.at[i * 3 + 1]!, z = p.at[i * 3 + 2]! - box.y;
    if (y < LOW || y > HIGH || Math.abs(x) > half || Math.abs(z) > half || p.opacity[i]! < 0.4 || p.size[i]! > 0.9) continue;
    let nx = p.facing[i * 3]!, nz = p.facing[i * 3 + 2]!;
    const up = Math.hypot(nx, nz);
    if (up < 0.97) continue;
    nx /= up; nz /= up;
    // The thing itself can be flat and upright too (a TV), so it doesn't get a say.
    if (Math.abs(x * c + z * s) < box.width / 2 + pad && Math.abs(-x * s + z * c) < box.depth / 2 + pad && y > box.z - pad && y < box.z + box.height + pad) continue;
    flat.push({ x, y, z, nx, nz, r: Math.min(0.4, p.size[i]! * 1.2) });
  }
  const found: { nx: number; nz: number; gap: number; area: number }[] = [], turns = 180 / TURN, slides = Math.ceil((2 * half * Math.SQRT2) / SLIDE) + 4, mid = slides >> 1;
  const votes = new Float32Array(turns * slides);
  for (const f of flat) {
    let a = Math.atan2(f.nz, f.nx), d = f.x * f.nx + f.z * f.nz;
    if (a < 0) { a += Math.PI; d = -d; }
    if (a >= Math.PI) { a -= Math.PI; d = -d; }
    votes[Math.min(turns - 1, Math.floor((a * 180) / Math.PI / TURN)) * slides + Math.round(d / SLIDE) + mid]! += f.r * f.r;
  }
  const tried = new Set<number>();
  for (let round = -known.length; round < 60; round++) {
    const hint = round < 0 ? known[-round - 1]! : null;
    let nx: number, nz: number, d: number;
    if (hint) ({ nx, nz } = hint), (d = hint.d - box.x * nx - box.y * nz);
    else {
      let best = 0, at = -1;
      for (let i = 0; i < votes.length; i++) if (votes[i]! > best && !tried.has(i)) { best = votes[i]!; at = i; }
      if (at < 0) break;
      tried.add(at);
      const t = ((((at / slides) | 0) + 0.5) * TURN * Math.PI) / 180;
      nx = Math.cos(t); nz = Math.sin(t); d = ((at % slides) - mid) * SLIDE;
    }
    for (const [band, turn] of [[hint ? 0.12 : 0.07, 0.985], [0.05, 0.99], [0.035, 0.995]] as const) {
      let m = 0, mx = 0, mz = 0, ax = 0, az = 0;
      const mine = flat.filter((f) => Math.abs(f.x * nx + f.z * nz - d) < band && Math.abs(f.nx * nx + f.nz * nz) > turn);
      for (const f of mine) { const w = f.r * f.r, k = f.nx * nx + f.nz * nz < 0 ? -w : w; m += w; mx += f.x * w; mz += f.z * w; ax += f.nx * k; az += f.nz * k; }
      if (!m) break;
      mx /= m; mz /= m;
      // Which way it runs: from where its points lie, helped by which way they face.
      let xx = 0, xz = 0, zz = 0;
      for (const f of mine) { const w = f.r * f.r, x = f.x - mx, z = f.z - mz; xx += w * x * x; xz += w * x * z; zz += w * z * z; }
      const spread = Math.sqrt(Math.max(xx, zz) / m), l = Math.hypot(ax, az), k = Math.min(1, spread / 0.5), along = 0.5 * Math.atan2(2 * xz, xx - zz);
      let px = -Math.sin(along), pz = Math.cos(along);
      if (px * ax + pz * az < 0) { px = -px; pz = -pz; }
      nx = px * k + (ax / l) * (1 - k); nz = pz * k + (az / l) * (1 - k);
      const h = Math.hypot(nx, nz);
      nx /= h; nz /= h; d = mx * nx + mz * nz;
    }
    if (d > 0) { nx = -nx; nz = -nz; d = -d; }
    // Within reach of the box, and enough of it showing right around there.
    if (-d > (box.width / 2) * Math.abs(nx * c + nz * s) + (box.depth / 2) * Math.abs(-nx * s + nz * c) + 0.35) continue;
    const side = (box.width / 2) * Math.abs(-nz * c + nx * s) + (box.depth / 2) * Math.abs(nz * s + nx * c) + 0.8;
    const wide = Math.ceil((2 * side) / PATCH), tall = Math.ceil((HIGH - LOW) / PATCH), seen = new Uint8Array(wide * tall);
    for (const f of flat) {
      if (Math.abs(f.x * nx + f.z * nz - d) > 0.03 || Math.abs(f.nx * nx + f.nz * nz) < 0.985) continue;
      const u = f.z * nx - f.x * nz + side, v = f.y - LOW;
      for (let y = Math.max(0, Math.floor((v - f.r) / PATCH + 0.5)); y < Math.min(tall, (v + f.r) / PATCH); y++)
        for (let x = Math.max(0, Math.floor((u - f.r) / PATCH + 0.5)); x < Math.min(wide, (u + f.r) / PATCH); x++) seen[y * wide + x] = 1;
    }
    let area = seen.reduce((a, b) => a + b, 0);
    if (area * PATCH * PATCH < (hint ? 0.4 : 1.3)) continue;
    if (hint) area *= 3;
    found.push({ nx, nz, gap: -d, area });
  }
  // Two at most, in a corner.
  found.sort((a, b) => b.area - a.area);
  // Both faces of one wall can be scanned, from two rooms: the box is on the nearer one.
  const near = (w?: (typeof found)[number]) => w && found.filter((o) => o.nx * w.nx + o.nz * w.nz > 0.996 && w.gap - o.gap < 0.35 && w.gap - o.gap > 0.07 && o.area > 0.8 * w.area).sort((a, b) => b.area - a.area)[0] || w;
  const first = found[0], second = first && found.find((w) => Math.abs(w.nx * first.nx + w.nz * first.nz) < 0.35);
  return [near(first), near(second)].filter((w) => !!w).map((w) => ({ nx: w.nx, nz: w.nz, d: box.x * w.nx + box.y * w.nz - w.gap }));
}
