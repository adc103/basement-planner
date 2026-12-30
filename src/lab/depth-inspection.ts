import type { DepthView } from './depth-decode.js';
import type { LockedLine } from './line-room.js';

export type Display = 'walls' | 'raw' | 'both';
export type SnapshotMode = 'live' | 'frozen' | 'compare';

/** Pixel centers, positive axial depth, Y up. Only omit missing returns.
 * No height band, wall model, spatial smoothing or previous frames. */
export function unproject(v: DepthView, xyz: Float32Array): number {
  const { width, height, projection: p, pose: m, depth } = v;
  let k = 0;
  for (let row = 0; row < height; row++) {
    const dy = (1 - 2 * (row + .5) / height + p[9]) / p[5];
    for (let col = 0; col < width; col++) {
      const d = depth[row * width + col];
      if (!(d > 0 && Number.isFinite(d))) continue;
      const dx = (2 * (col + .5) / width - 1 + p[8]) / p[0];
      xyz[k++] = m[12] + d * (m[0]*dx + m[4]*dy - m[8]);
      xyz[k++] = m[13] + d * (m[1]*dx + m[5]*dy - m[9]);
      xyz[k++] = m[14] + d * (m[2]*dx + m[6]*dy - m[10]);
    }
  }
  return k / 3;
}

/** Compare a live room point to the pixel it projects onto in the saved
 * camera, never the same pixel index in two different camera poses.
 * Changes in visibility, including occlusion, also produce differences. */
export function difference(ref: DepthView, x: number, y: number, z: number): number {
  const { pose: m, projection: p, width, height } = ref;
  x -= m[12]; y -= m[13]; z -= m[14];
  const d = -(m[8]*x + m[9]*y + m[10]*z);
  if (!(d > 0)) return NaN;
  const col = Math.floor((1 - p[8] + p[0] * (m[0]*x+m[1]*y+m[2]*z) / d) * width / 2);
  const row = Math.floor((1 + p[9] - p[5] * (m[4]*x+m[5]*y+m[6]*z) / d) * height / 2);
  if (row < 0 || col < 0 || row >= height || col >= width) return NaN;
  const saved = ref.depth[row*width+col];
  return saved > 0 ? Math.abs(d-saved) : NaN;
}

/** Distance to a finite face. Points beyond its ends are unclassified. */
export function wallGap(w: LockedLine, x: number, z: number): number {
  const dx = x-w.a[0], dz = z-w.a[1];
  const ax = w.b[0]-w.a[0], az = w.b[1]-w.a[1];
  const along = dx*ax + dz*az;
  if (along < 0 || along > ax*ax + az*az) return NaN;
  const gap = Math.abs(dx*w.n[0]+dz*w.n[1]);
  return gap < .25 ? gap : NaN;
}

export class Inspection {
  mode: SnapshotMode = 'live';
  reference: DepthView | null = null;
  constructor(public display: Display) {}

  get action() {
    return this.mode === 'live' ? 'Freeze' : this.mode === 'frozen' ? 'Compare' : 'Clear';
  }

  advance(view: DepthView | null): boolean {
    if (this.mode === 'live') {
      if (!view) return false;
      // decode() owns the pixel array and captures immutable pose and projection.
      this.reference = view;
      this.mode = 'frozen';
    } else if (this.mode === 'frozen') this.mode = 'compare';
    else this.clear();
    return true;
  }

  clear(): void { this.reference = null; this.mode = 'live'; }
}
