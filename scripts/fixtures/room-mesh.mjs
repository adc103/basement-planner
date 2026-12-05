// A synthetic Hyperscape-like room mesh for tests: an L-shaped 8 x 6 m
// basement (42 m2 floor) with 2.4 m walls, a beam, a table and a partly
// scanned ceiling,
// turned by `yaw` and placed with its floor at `floorY` (meters, Y up).
// Returns non-indexed triangle positions.

export function roomMesh({ yaw = 0, floorY = 0, offset = [0, 0], seeThrough = false } = {}) {
  const tris = [];
  const H = 2.4;
  // Quad a-b-c-d (counter-clockwise seen from the side it faces).
  const quad = (a, b, c, d) => tris.push(...a, ...b, ...c, ...a, ...c, ...d);
  const outline = [[0, 0], [8, 0], [8, 4], [5, 4], [5, 6], [0, 6]];
  // Walls (wound so they face out of the room on purpose: real scans can face
  // either way, and the analysis must cope).
  for (let i = 0; i < outline.length; i++) {
    const [x0, z0] = outline[i];
    const [x1, z1] = outline[(i + 1) % outline.length];
    quad([x0, 0, z0], [x0, H, z0], [x1, H, z1], [x1, 0, z1]);
  }
  // Floor (up) and ceiling (down): the L as two rectangles.
  const rect = (x0, z0, x1, z1, y, upward) =>
    upward ? quad([x0, y, z0], [x0, y, z1], [x1, y, z1], [x1, y, z0]) : quad([x0, y, z0], [x1, y, z0], [x1, y, z1], [x0, y, z1]);
  rect(0, 0, 8, 4, 0, true);
  rect(0, 4, 5, 6, 0, true);
  // Ceiling scanned over the main part only, as real scans often are.
  rect(0, 0, 8, 4, H, false);
  // A beam under the ceiling and a table: boxes.
  const box = (x0, y0, z0, x1, y1, z1) => {
    rect(x0, z0, x1, z1, y1, true);
    rect(x0, z0, x1, z1, y0, false);
    quad([x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0]);
    quad([x1, y0, z1], [x0, y0, z1], [x0, y1, z1], [x1, y1, z1]);
    quad([x0, y0, z1], [x0, y0, z0], [x0, y1, z0], [x0, y1, z1]);
    quad([x1, y0, z0], [x1, y0, z1], [x1, y1, z1], [x1, y1, z0]);
  };
  box(0, 2.15, 3, 8, H, 3.3);
  box(2, 0, 1.5, 3, 0.75, 2.5);
  if (seeThrough) {
    // The long wall (z = 0) is thicker than traced: its back face is 0.28 m
    // behind. A picture frame hangs on its room side, and the room next door's
    // wall stands 1.5 m behind it (see roomSplats).
    quad([8, 0, -0.28], [8, H, -0.28], [0, H, -0.28], [0, 0, -0.28]);
    box(3.3, 1.1, 0, 4.7, 1.7, 0.05);
    quad([8, 0, -1.5], [8, H, -1.5], [0, H, -1.5], [0, 0, -1.5]);
  }
  // Turn and place.
  const c = Math.cos(yaw);
  const s = Math.sin(yaw);
  const out = new Float32Array(tris.length);
  for (let i = 0; i < tris.length; i += 3) {
    const x = tris[i];
    const z = tris[i + 2];
    out[i] = x * c - z * s + offset[0];
    out[i + 1] = tris[i + 1] + floorY;
    out[i + 2] = x * s + z * c + offset[1];
  }
  return out;
}

/**
 * A small photo scan of the same room, in the same frame: grey wall surfaces
 * and, 1.5 m beyond the long wall (z = 0), a magenta wall standing for "the
 * room next door", so see-through tests can tell the two apart by colour.
 */
export function roomSplats({ yaw = 0, floorY = 0, offset = [0, 0], seeThrough = false } = {}) {
  const out = [];
  const H = 2.4;
  const STEP = 0.1;
  const flat = (axis) => (axis === 'x' ? [0.003, 0.07, 0.07] : [0.07, 0.07, 0.003]);
  const c = Math.cos(yaw);
  const s = Math.sin(yaw);
  const put = (x, y, z, rgb, sz) =>
    out.push({ p: [x * c - z * s + offset[0], y + floorY, x * s + z * c + offset[1]], rgb, s: sz, a: 0.95 });
  const outline = [[0, 0], [8, 0], [8, 4], [5, 4], [5, 6], [0, 6]];
  for (let i = 0; i < outline.length; i++) {
    const [x0, z0] = outline[i];
    const [x1, z1] = outline[(i + 1) % outline.length];
    const len = Math.hypot(x1 - x0, z1 - z0);
    const sz = flat(x0 === x1 ? 'x' : 'z');
    for (let d = STEP / 2; d < len; d += STEP)
      for (let y = STEP / 2; y < H; y += STEP) put(x0 + ((x1 - x0) * d) / len, y, z0 + ((z1 - z0) * d) / len, [0.55, 0.55, 0.55], sz);
  }
  for (let x = STEP / 2; x < 8; x += STEP) for (let y = STEP / 2; y < H; y += STEP) put(x, y, -1.5, [1, 0, 1], flat('z'));
  if (seeThrough) {
    const thin = [0.04, 0.04, 0.003];
    // The long wall's back face (cyan), 0.28 m behind its room side.
    for (let x = STEP / 2; x < 8; x += STEP) for (let y = STEP / 2; y < H; y += STEP) put(x, y, -0.28, [0, 1, 1], flat('z'));
    // A yellow picture frame on the room side, over where the tests cut.
    for (let x = 3.3; x <= 4.7; x += 0.05) for (let y = 1.1; y <= 1.7; y += 0.05) put(x, y, 0.05, [1, 1, 0], thin);
    // An orange cabinet standing in the room in front of it.
    for (let x = 3.6; x <= 4.4; x += 0.05) for (let y = 0.02; y <= 0.9; y += 0.05) put(x, y, 2.0, [1, 0.5, 0], thin);
  }
  return out;
}

/**
 * Walls, floor and ceiling of a room given by its corners (plan meters, as the
 * emulator's Space Setup sees it), moved into a capture's own frame by the
 * inverse of `pose` (the pose that should line it back up), floor at floorY.
 */
export function outlineRoomMesh(corners, pose, floorY = 0, H = 2.4, door = null) {
  const c = Math.cos(-pose.yaw);
  const s = Math.sin(-pose.yaw);
  // capture = rotate(-yaw) * (plan - shift)
  const toCap = ([x, y]) => [c * (x - pose.x) - s * (y - pose.y), s * (x - pose.x) + c * (y - pose.y)];
  const pts = corners.map(toCap);
  const tris = [];
  const quad = (a, b, cc, d) => tris.push(...a, ...b, ...cc, ...a, ...cc, ...d);
  // Walls in strips, as a scanner's mesh would be (and the importer wants more than a few triangles).
  for (let i = 0; i < pts.length; i++) {
    const [x0, z0] = pts[i];
    const [x1, z1] = pts[(i + 1) % pts.length];
    const len = Math.hypot(x1 - x0, z1 - z0);
    // Cut points: even strips, plus the doorway's sides on the door's wall.
    const cuts = [...Array(9).keys()].map((k) => (k * len) / 8);
    if (door && door.edge === i) cuts.push(door.from, door.to);
    cuts.sort((p, q) => p - q);
    const at = (t) => [x0 + ((x1 - x0) * t) / len, z0 + ((z1 - z0) * t) / len];
    for (let k = 0; k + 1 < cuts.length; k++) {
      if (cuts[k + 1] - cuts[k] < 1e-6) continue;
      const [ax, az] = at(cuts[k]);
      const [bx, bz] = at(cuts[k + 1]);
      // In the doorway only the header above 2 m is wall.
      const inDoor = door && door.edge === i && cuts[k] >= door.from - 1e-6 && cuts[k + 1] <= door.to + 1e-6;
      const y0 = inDoor ? floorY + 2.03 : floorY;
      quad([ax, y0, az], [ax, floorY + H, az], [bx, floorY + H, bz], [bx, y0, bz]);
    }
  }
  // Floor as a fan (the outline is convex); the ceiling only half scanned, as
  // real scans often are (the bigger level is how the floor is told apart).
  for (let i = 1; i + 1 < pts.length; i++) {
    const [a, b, d] = [pts[0], pts[i], pts[i + 1]];
    // Floor faces up, ceiling down (wound for an outline counter-clockwise on the plan).
    tris.push(a[0], floorY, a[1], d[0], floorY, d[1], b[0], floorY, b[1]);
    if (i === 1) tris.push(a[0], floorY + H, a[1], b[0], floorY + H, b[1], d[0], floorY + H, d[1]);
  }
  return new Float32Array(tris);
}
