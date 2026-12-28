/** One finish's worth of triangles, as compileFixtureModel bakes them: y up, front toward +z. */
export interface PictureMesh {
  positions: ArrayLike<number>;
  normals: ArrayLike<number>;
  /** Linear RGB. */
  colors: ArrayLike<number>;
  /** Roughness, metalness and opacity for each vertex. */
  styles: ArrayLike<number>;
}

// Seen from the front right and a little above.
const TURN = -0.62, TILT = 0.42;
const LIGHT = [-0.35, 0.8, 0.49];
const srgb = (v: number) => 255 * (v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055);

/**
 * A small picture of a model for a button, drawn on the CPU so it never touches the frame being shown in the headset.
 * Transparent where the model is not. `scale` samples a side are averaged for smooth edges.
 */
export function modelPicture(meshes: readonly PictureMesh[], width: number, height: number, scale = 2): Uint8ClampedArray {
  const w = width * scale, h = height * scale;
  const ct = Math.cos(TURN), st = Math.sin(TURN), cp = Math.cos(TILT), sp = Math.sin(TILT);
  // View x, y (up) and depth (toward the viewer) of a point.
  const view = (x: number, y: number, z: number, out: number[], k: number) => {
    const rx = x * ct + z * st, rz = -x * st + z * ct;
    out[k] = rx;
    out[k + 1] = y * cp - rz * sp;
    out[k + 2] = y * sp + rz * cp;
  };
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  const views = meshes.map((m) => {
    const v = new Array<number>(m.positions.length);
    for (let i = 0; i < m.positions.length; i += 3) {
      view(m.positions[i]!, m.positions[i + 1]!, m.positions[i + 2]!, v, i);
      x0 = Math.min(x0, v[i]!); x1 = Math.max(x1, v[i]!);
      y0 = Math.min(y0, v[i + 1]!); y1 = Math.max(y1, v[i + 1]!);
    }
    return v;
  });
  const out = new Uint8ClampedArray(width * height * 4);
  if (!(x1 > x0 && y1 > y0)) return out;
  const fit = Math.min((w * 0.94) / (x1 - x0), (h * 0.94) / (y1 - y0));
  const ox = w / 2 - (fit * (x0 + x1)) / 2, oy = h / 2 + (fit * (y0 + y1)) / 2;
  const rgba = new Float32Array(w * h * 4), depth = new Float32Array(w * h).fill(-Infinity);
  // Solid parts first, then see-through ones over them.
  for (const clear of [false, true])
    meshes.forEach((m, k) => {
      const v = views[k]!;
      for (let i = 0; i < v.length; i += 9) {
        const alpha = m.styles[i + 2]!;
        if (alpha < 1 !== clear) continue;
        const ax = v[i]! * fit + ox, ay = oy - v[i + 1]! * fit, bx = v[i + 3]! * fit + ox, by = oy - v[i + 4]! * fit, cx = v[i + 6]! * fit + ox, cy = oy - v[i + 7]! * fit;
        const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
        if (Math.abs(area) < 1e-6) continue;
        const nx = m.normals[i]!, ny = m.normals[i + 1]!, nz = m.normals[i + 2]!;
        const lit = 0.5 + 0.5 * Math.max(0, nx * LIGHT[0]! + ny * LIGHT[1]! + nz * LIGHT[2]!) + 0.12 * Math.max(0, ny);
        const r = m.colors[i]! * lit, g = m.colors[i + 1]! * lit, b = m.colors[i + 2]! * lit;
        const minX = Math.max(0, Math.floor(Math.min(ax, bx, cx))), maxX = Math.min(w - 1, Math.ceil(Math.max(ax, bx, cx)));
        const minY = Math.max(0, Math.floor(Math.min(ay, by, cy))), maxY = Math.min(h - 1, Math.ceil(Math.max(ay, by, cy)));
        for (let y = minY; y <= maxY; y++)
          for (let x = minX; x <= maxX; x++) {
            const px = x + 0.5, py = y + 0.5;
            const u = ((bx - px) * (cy - py) - (by - py) * (cx - px)) / area, q = ((cx - px) * (ay - py) - (cy - py) * (ax - px)) / area, t = 1 - u - q;
            if (u < 0 || q < 0 || t < 0) continue;
            const at = y * w + x, z = u * v[i + 2]! + q * v[i + 5]! + t * v[i + 8]!;
            if (z <= depth[at]!) continue;
            const o = at * 4, keep = 1 - alpha;
            if (!clear) depth[at] = z;
            rgba[o] = r * alpha + rgba[o]! * keep;
            rgba[o + 1] = g * alpha + rgba[o + 1]! * keep;
            rgba[o + 2] = b * alpha + rgba[o + 2]! * keep;
            rgba[o + 3] = alpha + rgba[o + 3]! * keep;
          }
      }
    });
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let j = 0; j < scale; j++)
        for (let i = 0; i < scale; i++) {
          const o = ((y * scale + j) * w + x * scale + i) * 4;
          r += rgba[o]!; g += rgba[o + 1]!; b += rgba[o + 2]!; a += rgba[o + 3]!;
        }
      if (!a) continue;
      const o = (y * width + x) * 4;
      out[o] = srgb(r / a);
      out[o + 1] = srgb(g / a);
      out[o + 2] = srgb(b / a);
      out[o + 3] = (255 * a) / (scale * scale);
    }
  return out;
}
