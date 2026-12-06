/**
 * View-dependent colour (spherical harmonics, the standard 3DGS bands and
 * constants, as Spark and Hyperscape evaluate them) for one viewing
 * direction, so a splat seen only through a hole can carry a fixed colour.
 *
 * `dir` is the unit direction from the eye to the splat, in the splat's own
 * frame. `bands` holds degree 1, 2, 3 coefficients for one splat, each
 * coefficient's rgb in a row (3, 5, 7 coefficients). Adds into `out`.
 */
const C1 = 0.4886025119029199;
const C2 = [1.0925484305920792, -1.0925484305920792, 0.31539156525252005, -1.0925484305920792, 0.5462742152960396];
const C3 = [-0.5900435899266435, 2.890611442640554, -0.4570457994644658, 0.3731763325901154, -0.4570457994644658, 1.445305721320277, -0.5900435899266435];

/** The basis weights for a direction: 3 + 5 + 7 values in coefficient order. */
export function shBasis(x: number, y: number, z: number, out = new Float64Array(15)): Float64Array {
  const xx = x * x, yy = y * y, zz = z * z, xy = x * y, yz = y * z, xz = x * z;
  out[0] = -C1 * y;
  out[1] = C1 * z;
  out[2] = -C1 * x;
  out[3] = C2[0]! * xy;
  out[4] = C2[1]! * yz;
  out[5] = C2[2]! * (2 * zz - xx - yy);
  out[6] = C2[3]! * xz;
  out[7] = C2[4]! * (xx - yy);
  out[8] = C3[0]! * y * (3 * xx - yy);
  out[9] = C3[1]! * xy * z;
  out[10] = C3[2]! * y * (4 * zz - xx - yy);
  out[11] = C3[3]! * z * (2 * zz - 3 * xx - 3 * yy);
  out[12] = C3[4]! * x * (4 * zz - xx - yy);
  out[13] = C3[5]! * z * (xx - yy);
  out[14] = C3[6]! * x * (xx - 3 * yy);
  return out;
}

/** Add the view-dependent part for basis `w` to rgb `out` (from coefficient arrays per band, rows of rgb starting at `at[b]`). */
export function addSh(out: Float32Array | number[], o: number, bands: Float32Array[], at: number[], w: Float64Array): void {
  let k = 0;
  for (let b = 0; b < bands.length; b++) {
    const band = bands[b]!;
    const terms = b === 0 ? 3 : b === 1 ? 5 : 7;
    let j = at[b]!;
    for (let t = 0; t < terms; t++, k++, j += 3) {
      const wk = w[k]!;
      out[o] += wk * band[j]!;
      out[o + 1] += wk * band[j + 1]!;
      out[o + 2] += wk * band[j + 2]!;
    }
  }
}
