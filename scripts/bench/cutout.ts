/**
 * Cut-out splat benchmark: a synthetic scanned basement (about 2M splats on
 * floors, walls, ceilings and furniture, both sides of a wall), one cut
 * through that wall (a doorway, or the whole wall removed), the app's own set
 * builder, pruner and CutSplatMesh, drawn from a few eye positions and timed
 * with GPU timer queries. Variants are switched on the same data, and each
 * variant's image is compared with the baseline's.
 *
 * Open /scripts/bench/cutout.html?cut=door|wall&prune=1&size=920x800 in the
 * dev server; results land in window.benchResult (see scripts/bench-cutout.mjs).
 */
import {
  ArrayCamera,
  Matrix4,
  Vector4,
  CustomBlending,
  FloatType,
  HalfFloatType,
  LinearFilter,
  Mesh,
  OneFactor,
  OneMinusSrcAlphaFactor,
  OrthographicCamera,
  PerspectiveCamera,
  PlaneGeometry,
  Scene,
  ShaderMaterial,
  WebGLRenderer,
  WebGLRenderTarget,
} from '@iwsdk/core';
import { CutSplatMesh } from '../../src/capture/cut-splat-mesh';
import { LowResSplats } from '../../src/capture/low-res-splats';
import { debugLog } from '../../src/app/debug-report';
import { revealClip, writeClipUniforms, type ClipWindow } from '../../src/capture/reveal-clip';
import { buildCutData, FLOATS_PER_SPLAT } from '../../src/core/cutSplatData';
import { addSh, shBasis } from '../../src/core/shBake';
import { applyPruneMask, Pruner } from '../../src/core/cutPrune';
import { decodeHyperscapeSpz, gunzip, isHyperscapeSpz, type DecodedSplats } from '../../src/core/hyperscapeSpz';
import type { VisRegion, VisWindow } from '../../src/core/splatVisibility';

/** share: the pruner's bar (see cutPrune's PRUNE_MIN_SHARE), in 255ths; default 1. scale: splats drawn offscreen at this share of each side, then laid over the frame. */
type Variant = { name: string; defines: Record<string, number>; packed?: boolean; share?: number; scale?: number };
declare global {
  interface Window {
    benchResult?: unknown;
    benchVariants?: Variant[];
    benchImages?: Record<string, string>;
  }
}

const q = new URLSearchParams(location.search);
const CUT = q.get('cut') ?? 'door';
const PRUNE = q.get('prune') !== '0';
const [W, H] = (q.get('size') ?? '920x800').split('x').map(Number) as [number, number];
const FRAMES = Number(q.get('frames') ?? 4);
const SEED = 7;

// A deterministic generator, so every run draws the same room.
let state = SEED;
const rand = () => (state = (state * 1664525 + 1013904223) >>> 0) / 4294967296;
const gauss = () => Math.sqrt(-2 * Math.log(rand() + 1e-12)) * Math.cos(2 * Math.PI * rand());

/** Splats over the rectangles: centre, two in-plane axes, normal, colour, density per m². */
function makeScan(): DecodedSplats {
  type Rect = { o: number[]; u: number[]; v: number[]; color: number[] };
  const rects: Rect[] = [];
  const box = (x: number, z: number, w: number, d: number, h: number, color: number[]) => {
    const [x0, x1, z0, z1] = [x - w / 2, x + w / 2, z - d / 2, z + d / 2];
    rects.push({ o: [x0, h, z0], u: [w, 0, 0], v: [0, 0, d], color }); // top
    rects.push({ o: [x0, 0, z0], u: [w, 0, 0], v: [0, h, 0], color });
    rects.push({ o: [x0, 0, z1], u: [w, 0, 0], v: [0, h, 0], color });
    rects.push({ o: [x0, 0, z0], u: [0, 0, d], v: [0, h, 0], color });
    rects.push({ o: [x1, 0, z0], u: [0, 0, d], v: [0, h, 0], color });
  };
  // Two rooms, x -3..3, either side of the wall at z 0 (6 in thick), 2.4 m high.
  for (const [z0, z1] of [
    [-5, -0.08],
    [0.08, 5],
  ] as const) {
    const d = z1 - z0;
    rects.push({ o: [-3, 0, z0], u: [6, 0, 0], v: [0, 0, d], color: [0.45, 0.4, 0.35] }); // floor
    rects.push({ o: [-3, 2.4, z0], u: [6, 0, 0], v: [0, 0, d], color: [0.8, 0.8, 0.78] }); // ceiling
    rects.push({ o: [-3, 0, z0], u: [0, 0, d], v: [0, 2.4, 0], color: [0.7, 0.68, 0.6] });
    rects.push({ o: [3, 0, z0], u: [0, 0, d], v: [0, 2.4, 0], color: [0.7, 0.68, 0.6] });
    const far = z0 < 0 ? z0 : z1;
    rects.push({ o: [-3, 0, far], u: [6, 0, 0], v: [0, 2.4, 0], color: [0.65, 0.7, 0.72] });
    // The cut wall's face on this side.
    rects.push({ o: [-3, 0, z0 < 0 ? z1 : z0], u: [6, 0, 0], v: [0, 2.4, 0], color: [0.75, 0.72, 0.66] });
  }
  box(-1.5, -3.5, 2, 0.9, 0.8, [0.3, 0.35, 0.5]); // couch
  box(1.2, -2, 1.2, 0.8, 0.75, [0.5, 0.35, 0.2]); // table
  box(2.6, -4.6, 0.8, 0.4, 1.9, [0.4, 0.3, 0.25]); // shelf
  box(-2.5, 3, 1.5, 0.7, 0.9, [0.35, 0.3, 0.3]);
  box(1.5, 2.5, 1, 1, 0.8, [0.5, 0.45, 0.4]);
  const DENSITY = Number(q.get('density') ?? 9000);
  let n = 0;
  const counts = rects.map((r) => {
    const a = Math.hypot(...r.u) * Math.hypot(...r.v);
    const k = Math.round(a * DENSITY);
    n += k;
    return k;
  });
  const s: DecodedSplats = {
    count: n,
    degree: 0,
    centers: new Float32Array(n * 3),
    scales: new Float32Array(n * 3),
    quats: new Float32Array(n * 4),
    opacity: new Float32Array(n),
    rgb: new Float32Array(n * 3),
    sh: [],
  } as unknown as DecodedSplats;
  let i = 0;
  rects.forEach((r, ri) => {
    const lu = Math.hypot(...r.u),
      lv = Math.hypot(...r.v);
    const eu = r.u.map((c) => c / lu),
      ev = r.v.map((c) => c / lv);
    const nrm = [
      eu[1]! * ev[2]! - eu[2]! * ev[1]!,
      eu[2]! * ev[0]! - eu[0]! * ev[2]!,
      eu[0]! * ev[1]! - eu[1]! * ev[0]!,
    ];
    // Rotation whose columns are eu, ev, nrm, as a quaternion (xyzw).
    const m00 = eu[0]!,
      m10 = eu[1]!,
      m20 = eu[2]!,
      m01 = ev[0]!,
      m11 = ev[1]!,
      m21 = ev[2]!,
      m02 = nrm[0]!,
      m12 = nrm[1]!,
      m22 = nrm[2]!;
    const tr = m00 + m11 + m22;
    let qx, qy, qz, qw;
    if (tr > 0) {
      const S = Math.sqrt(tr + 1) * 2;
      qw = 0.25 * S;
      qx = (m21 - m12) / S;
      qy = (m02 - m20) / S;
      qz = (m10 - m01) / S;
    } else if (m00 > m11 && m00 > m22) {
      const S = Math.sqrt(1 + m00 - m11 - m22) * 2;
      qw = (m21 - m12) / S;
      qx = 0.25 * S;
      qy = (m01 + m10) / S;
      qz = (m02 + m20) / S;
    } else if (m11 > m22) {
      const S = Math.sqrt(1 + m11 - m00 - m22) * 2;
      qw = (m02 - m20) / S;
      qx = (m01 + m10) / S;
      qy = 0.25 * S;
      qz = (m12 + m21) / S;
    } else {
      const S = Math.sqrt(1 + m22 - m00 - m11) * 2;
      qw = (m10 - m01) / S;
      qx = (m02 + m20) / S;
      qy = (m12 + m21) / S;
      qz = 0.25 * S;
    }
    for (let k = 0; k < counts[ri]!; k++, i++) {
      const a = rand(),
        b = rand(),
        off = gauss() * 0.006;
      for (let c = 0; c < 3; c++) s.centers[i * 3 + c] = r.o[c]! + r.u[c]! * a + r.v[c]! * b + nrm[c]! * off;
      // Mostly small flat splats, some larger soft ones (as a real scan's mix).
      const soft = rand() < 0.15;
      const base = soft ? 0.03 : 0.008;
      s.scales[i * 3] = base * Math.exp(gauss() * 0.5);
      s.scales[i * 3 + 1] = base * Math.exp(gauss() * 0.5);
      s.scales[i * 3 + 2] = soft ? 0.01 : 0.0015;
      // A little turn about the normal, so footprints vary.
      const t = rand() * Math.PI,
        ct = Math.cos(t / 2),
        st = Math.sin(t / 2);
      // q * (rotation about local z by t).
      s.quats[i * 4] = qx * ct + qy * st;
      s.quats[i * 4 + 1] = qy * ct - qx * st;
      s.quats[i * 4 + 2] = qz * ct + qw * st;
      s.quats[i * 4 + 3] = qw * ct - qz * st;
      s.opacity[i] = soft ? 0.05 + rand() * 0.4 : 0.55 + rand() * 0.45;
      const shade = 0.85 + rand() * 0.3;
      for (let c = 0; c < 3; c++) s.rgb[i * 3 + c] = r.color[c]! * shade;
    }
  });
  return s;
}

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
/**
 * A real scan: ?scan=/local-data/scan.spz (a Hyperscape SPZ, z up) is turned
 * into plan space (y up, plan z = -scan y), as the app does once a capture is placed.
 */
const SCAN_URL = q.get('scan');
const Z_UP_TO_PLAN = [1, 0, 0, 0, 0, 0, -1, 0, 0, 1, 0, 0, 0, 0, 0, 1];
// ?toplan=16 numbers (column-major): the scan's placement, as the app's splatToPlan gives it.
const TO_PLAN = q.get('toplan')?.split(',').map(Number) ?? (SCAN_URL ? Z_UP_TO_PLAN : IDENTITY);

/**
 * The cut: ?win=ox,oz,dx,dz,u0,u1,top (plan-space metres): a wall line from
 * (ox, oz) along (dx, dz), the hole from u0 to u1 along it and from the floor
 * to top. Eyes stand on the left of the line (+(-dz, dx)). Defaults: the
 * synthetic room's doorway, or its whole wall with cut=wall.
 */
const [ox, oz, wdx, wdz, u0, u1, top, bottom = 0] = (
  q.get('win') ?? (CUT === 'wall' ? '-3,0,1,0,0,6,2.4' : '-3,0,1,0,2.55,3.45,2.03')
)
  .split(',')
  .map(Number) as number[];
// The wall's thickness (?thick=, metres): its two faces bound the hole.
const half = Number(q.get('thick') ?? 0.16) / 2;
const len = Math.hypot(wdx!, wdz!);
const tx = wdx! / len,
  tz = wdz! / len;
const outline = [
  { u: u0!, v: bottom },
  { u: u1!, v: bottom },
  { u: u1!, v: top! },
  { u: u0!, v: top! },
];
const clipWindow: ClipWindow = {
  ox: ox!,
  oz: oz!,
  dx: tx,
  dz: tz,
  b0: -half - 0.03,
  b1: half + 0.03,
  a0: -half,
  a1: half,
  outline,
};
// Plan-space helpers: a point at `along` the wall and `out` metres to the eye side.
const nx = -tz,
  nz = tx;
const mid = (u0! + u1!) / 2;
const at = (along: number, out: number, y: number): [number, number, number] => [
  ox! + tx * along + nx * out,
  y,
  oz! + tz * along + nz * out,
];
// The eye side: 3 m either way along the wall and 0.1 to 5 m out, as an axis-aligned box.
const corners = [at(mid - 3, 0.1, 0), at(mid + 3, 0.1, 0), at(mid - 3, 5, 0), at(mid + 3, 5, 0)];
const region: VisRegion = {
  minX: Math.min(...corners.map((c) => c[0])),
  maxX: Math.max(...corners.map((c) => c[0])),
  minY: 0.7,
  maxY: 2.1,
  minZ: Math.min(...corners.map((c) => c[2])),
  maxZ: Math.max(...corners.map((c) => c[2])),
};
const visWindow: VisWindow = { ...clipWindow, eyeSide: 1, eyeRegion: region };

/** Eye positions and where they look, around the cut. */
const VIEWS: { name: string; eye: [number, number, number]; at: [number, number, number] }[] = [
  { name: 'straight 1.5 m', eye: at(mid, 1.5, 1.6), at: at(mid, -3, 1.2) },
  { name: 'straight 3 m', eye: at(mid, 3, 1.6), at: at(mid, -3, 1.2) },
  { name: 'oblique 45deg 2 m', eye: at(mid + 1.5, 1.5, 1.6), at: at(mid - 1, -1, 1.2) },
  { name: 'cut at edge of view', eye: at(mid, 2, 1.6), at: at(mid + 2.2, 0, 1.4) },
  { name: 'close 0.6 m', eye: at(mid + 0.2, 0.6, 1.5), at: at(mid, -3, 1.2) },
];

async function loadScan(url: string): Promise<DecodedSplats> {
  let raw = new Uint8Array(await (await fetch(url)).arrayBuffer());
  if (!isHyperscapeSpz(raw)) raw = await gunzip(raw);
  // As the app's cut-out sets: up to degree-3 colour, baked toward the hole.
  return decodeHyperscapeSpz(raw, 3);
}

/**
 * ?free=ex,ey,ez,yaw,pitch,hfov: no cut. The whole scan from that eye, in the
 * scan's own z-up frame, posed as the hyperscape-spz-tools viewer's setPose
 * (degrees; forward = (cos p cos y, cos p sin y, sin p), fov horizontal), to
 * compare a frame with that viewer. Colour is evaluated for the direction from
 * the eye, splats are sorted back to front by distance from it.
 */
function subset(s: DecodedSplats, keep: number[]): DecodedSplats {
  const pick = (a: Float32Array, k: number) => {
    const out = new Float32Array(keep.length * k);
    keep.forEach((i, j) => out.set(a.subarray(i * k, i * k + k), j * k));
    return out;
  };
  return {
    ...s,
    count: keep.length,
    centers: pick(s.centers, 3),
    scales: pick(s.scales, 3),
    quats: pick(s.quats, 4),
    opacity: pick(s.opacity, 1),
    rgb: pick(s.rgb, 3),
    sh: s.sh.map((band, b) => pick(band, [9, 15, 21][b]!)),
  };
}

async function freeView(log: (t: string) => void): Promise<void> {
  const [ex, ey, ez, yawDeg, pitchDeg, hfovDeg] = q.get('free')!.split(',').map(Number) as number[];
  let scan = await loadScan(SCAN_URL!);
  // ?beyond=1: only splats past the cut's wall (more than half its thickness on the far side), for a cut's ground truth.
  if (q.get('beyond')) {
    const m = TO_PLAN,
      keep: number[] = [];
    for (let i = 0; i < scan.count; i++) {
      const x = scan.centers[i * 3]!,
        y = scan.centers[i * 3 + 1]!,
        z = scan.centers[i * 3 + 2]!;
      const px = m[0]! * x + m[4]! * y + m[8]! * z + m[12]!,
        pz = m[2]! * x + m[6]! * y + m[10]! * z + m[14]!;
      if ((px - ox!) * nx + (pz - oz!) * nz < -half) keep.push(i);
    }
    scan = subset(scan, keep);
  }
  const n = scan.count;
  const eye = [ex!, ey!, ez!];
  const dist = new Float32Array(n);
  for (let i = 0; i < n; i++)
    dist[i] = Math.hypot(
      scan.centers[i * 3]! - eye[0]!,
      scan.centers[i * 3 + 1]! - eye[1]!,
      scan.centers[i * 3 + 2]! - eye[2]!,
    );
  const order = Uint32Array.from({ length: n }, (_, i) => i).sort((a, b) => dist[b]! - dist[a]!);
  const data = new Float32Array(n * FLOATS_PER_SPLAT);
  const w = new Float64Array(15);
  const at = [0, 0, 0];
  for (let o = 0; o < n; o++) {
    const i = order[o]!,
      c = i * 3,
      f = o * FLOATS_PER_SPLAT;
    data.set([scan.centers[c]!, scan.centers[c + 1]!, scan.centers[c + 2]!, scan.opacity[i]!], f);
    data.set(scan.quats.subarray(i * 4, i * 4 + 4), f + 4);
    data.set(scan.scales.subarray(c, c + 3), f + 8);
    data.set(scan.rgb.subarray(c, c + 3), f + 12);
    if (scan.sh.length) {
      const d = dist[i]! || 1;
      shBasis(
        (scan.centers[c]! - eye[0]!) / d,
        (scan.centers[c + 1]! - eye[1]!) / d,
        (scan.centers[c + 2]! - eye[2]!) / d,
        w,
      );
      ((at[0] = i * 9), (at[1] = i * 15), (at[2] = i * 21));
      addSh(data, f + 12, scan.sh, at, w);
    }
    for (let k = 12; k < 15; k++) data[f + k] = Math.max(0, data[f + k]!);
  }
  log(`free view: ${n.toLocaleString()} splats sorted and coloured for the eye`);
  const canvas = document.createElement('canvas');
  document.body.append(canvas);
  const renderer = new WebGLRenderer({ canvas, antialias: false, preserveDrawingBuffer: true });
  renderer.setPixelRatio(1);
  renderer.setSize(W, H, false);
  renderer.setClearColor(0x000000, 1);
  const scene = new Scene();
  const mesh = new CutSplatMesh(data, false, false);
  mesh.material.stencilWrite = false;
  mesh.material.depthTest = false;
  scene.add(mesh);
  writeClipUniforms(revealClip, []);
  const r = Math.PI / 180,
    yaw = yawDeg! * r,
    pitch = pitchDeg! * r;
  const vfov = (2 * Math.atan(Math.tan((hfovDeg! * r) / 2) * (H / W))) / r;
  const camera = new PerspectiveCamera(vfov, W / H, 0.1, 1500);
  camera.up.set(0, 0, 1);
  camera.position.set(ex!, ey!, ez!);
  camera.lookAt(ex! + Math.cos(pitch) * Math.cos(yaw), ey! + Math.cos(pitch) * Math.sin(yaw), ez! + Math.sin(pitch));
  camera.updateMatrixWorld();
  // ?viaplan=1: the same frame drawn through the placement (mesh in plan space, camera moved with it), to test that path.
  if (q.get('viaplan')) {
    const m = new Matrix4().fromArray(TO_PLAN);
    mesh.matrixAutoUpdate = false;
    mesh.matrix.copy(m);
    mesh.matrixWorldNeedsUpdate = true;
    camera.matrixAutoUpdate = false;
    camera.matrix.premultiply(m);
    camera.matrixWorldNeedsUpdate = true;
    camera.updateMatrixWorld(true);
  }
  renderer.render(scene, camera);
  window.benchImages = { bench: canvas.toDataURL('image/png') };
  window.benchResult = { free: true, splats: n };
}

async function main() {
  const log = (t: string) => ((document.getElementById('log')!.textContent += t + '\n'), console.info('[bench] ' + t));
  let t0 = performance.now();
  const scan = SCAN_URL ? await loadScan(SCAN_URL) : makeScan();
  log(`scan: ${scan.count.toLocaleString()} splats in ${Math.round(performance.now() - t0)} ms`);
  t0 = performance.now();
  let data = buildCutData(scan, TO_PLAN, [visWindow], region);
  const full = data.length / FLOATS_PER_SPLAT;
  log(`set: ${full.toLocaleString()} splats in ${Math.round(performance.now() - t0)} ms`);
  // Pruned once; each bar (share, in 255ths) is a different keep mask over the same shares.
  const pruned = new Map<number, Float32Array>();
  let pruner: Pruner | null = null;
  if (PRUNE) {
    t0 = performance.now();
    pruner = new Pruner(data, TO_PLAN, [visWindow], region);
    while (!pruner.step());
    log(`pruned from ${pruner.result().eyes} eyes in ${Math.round(performance.now() - t0)} ms`);
  }
  const prunedAt = (share: number): Float32Array => {
    if (!pruner) return data;
    let d = pruned.get(share);
    if (!d) {
      const { keep } = pruner.result(share / 255);
      d = keep ? applyPruneMask(data, keep) : data;
      pruned.set(share, d);
      log(`bar ${share}/255: ${(d.length / FLOATS_PER_SPLAT).toLocaleString()} splats kept`);
    }
    return d;
  };
  data = prunedAt(1);
  const count = data.length / FLOATS_PER_SPLAT;

  const canvas = document.createElement('canvas');
  document.body.append(canvas);
  const renderer = new WebGLRenderer({ canvas, antialias: false, preserveDrawingBuffer: true });
  renderer.setPixelRatio(1);
  renderer.setSize(W, H, false);
  renderer.setClearColor(0x000000, 1);
  const gl = renderer.getContext() as WebGL2RenderingContext;
  const timer = gl.getExtension('EXT_disjoint_timer_query_webgl2') as {
    TIME_ELAPSED_EXT: number;
    GPU_DISJOINT_EXT: number;
  } | null;
  const scene = new Scene();
  // One mesh per data format and pruning bar, alone (without the app's stencil mask and depth passes).
  const meshes = new Map<string, CutSplatMesh>();
  const meshFor = (v: Variant): CutSplatMesh => {
    const key = `${v.packed ? 1 : 0}|${v.share ?? 1}`;
    let m = meshes.get(key);
    if (!m) {
      const d = prunedAt(v.share ?? 1);
      const t = performance.now();
      m = new CutSplatMesh(d.slice(), false, !!v.packed);
      log(
        `${key}: ${(d.length / FLOATS_PER_SPLAT).toLocaleString()} splats, ${(m.bytes / 1048576).toFixed(1)} MB, made in ${Math.round(performance.now() - t)} ms`,
      );
      // The set stays in the scan's frame (as in the app, where the mesh hangs under it).
      m.matrixAutoUpdate = false;
      m.matrix.fromArray(TO_PLAN);
      // Without this, three keeps the identity world matrix (matrixAutoUpdate is off).
      m.matrixWorldNeedsUpdate = true;
      m.material.stencilWrite = false;
      m.material.depthTest = false;
      m.visible = false;
      scene.add(m);
      meshes.set(key, m);
    }
    return m;
  };
  let mesh!: CutSplatMesh;
  // ?noclip=1: no per-splat clip, to tell the clip from the set (debugging).
  writeClipUniforms(revealClip, q.get('noclip') ? [] : [clipWindow]);
  // Quest 3 eye: 52 x 48 degree half-angles.
  const camera = new PerspectiveCamera(96, Math.tan((52 * Math.PI) / 180) / Math.tan((48 * Math.PI) / 180), 0.05, 50);
  const live = { EARLY_REJECT: 1, ALPHA_CUTOFF: 1 };
  const variants: Variant[] = window.benchVariants ?? [
    { name: 'live', defines: live, packed: true },
    { name: 'splats at 70%', defines: live, packed: true, scale: 0.7 },
    { name: 'splats at 50%', defines: live, packed: true, scale: 0.5 },
  ];

  // Low-resolution pass: the splats into a transparent half-float target (same premultiplied blending,
  // so colour and coverage are exactly what they would add to the frame), then laid over the frame.
  const lowTargets = new Map<number, WebGLRenderTarget>();
  const quadScene = new Scene();
  const quadCamera = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const quadMaterial = new ShaderMaterial({
    uniforms: { map: { value: null } },
    vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: 'uniform sampler2D map; varying vec2 vUv; void main() { gl_FragColor = texture2D(map, vUv); }',
    blending: CustomBlending,
    blendSrc: OneFactor,
    blendDst: OneMinusSrcAlphaFactor,
    depthTest: false,
    depthWrite: false,
  });
  quadScene.add(new Mesh(new PlaneGeometry(2, 2), quadMaterial));
  let scale = 1;
  const draw = () => {
    if (scale >= 1) return renderer.render(scene, camera);
    let target = lowTargets.get(scale);
    if (!target) {
      target = new WebGLRenderTarget(Math.round(W * scale), Math.round(H * scale), {
        type: HalfFloatType,
        minFilter: LinearFilter,
        magFilter: LinearFilter,
        depthBuffer: false,
      });
      lowTargets.set(scale, target);
    }
    renderer.setRenderTarget(target);
    renderer.setClearColor(0x000000, 0);
    renderer.clear();
    renderer.render(scene, camera);
    renderer.setRenderTarget(null);
    renderer.setClearColor(0x000000, 1);
    renderer.clear();
    quadMaterial.uniforms.map!.value = target.texture;
    const auto = renderer.autoClear;
    renderer.autoClear = false;
    renderer.render(quadScene, quadCamera);
    renderer.autoClear = auto;
  };

  const timeFrame = async (): Promise<number> => {
    if (!timer) {
      const t = performance.now();
      draw();
      gl.finish();
      return performance.now() - t;
    }
    const query = gl.createQuery()!;
    gl.beginQuery(timer.TIME_ELAPSED_EXT, query);
    draw();
    gl.endQuery(timer.TIME_ELAPSED_EXT);
    gl.finish();
    for (let i = 0; i < 400 && !gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE); i++)
      await new Promise((r) => setTimeout(r, 5));
    const ns = gl.getQueryParameter(query, gl.QUERY_RESULT) as number;
    gl.deleteQuery(query);
    return ns / 1e6;
  };
  const pixels = () => {
    const out = new Uint8Array(W * H * 4);
    gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, out);
    return out;
  };

  // Exact pixel work: the same draw, each fragment adding 1 (red: shaded; green: blended, not discarded).
  gl.getExtension('EXT_color_buffer_float');
  const countTarget = new WebGLRenderTarget(W, H, { type: FloatType });
  const countMaterial = (m: ShaderMaterial) => {
    const c = m.clone();
    c.uniforms = m.uniforms;
    c.fragmentShader = `precision highp float;
in vec4 vRgba; in vec2 vSplatUv; flat in float vCenterLength;
layout(location = 0) out highp vec4 fragColor;
void main() {
  float radial = dot(vSplatUv, vSplatUv), c2 = vCenterLength * vCenterLength;
  float alpha = vRgba.a * (1.0 - radial / (1.0 + radial / c2) / 9.0);
  fragColor = vec4(1.0, alpha < float(ALPHA_CUTOFF) / 255.0 ? 0.0 : 1.0, 0.0, 1.0);
}`;
    c.blending = CustomBlending;
    c.blendSrc = OneFactor;
    c.blendDst = OneFactor;
    return c;
  };
  const countTargets = new Map<number, WebGLRenderTarget>([[1, countTarget]]);
  const countFragments = (at = 1): { shaded: number; blended: number } => {
    let target = countTargets.get(at);
    if (!target)
      countTargets.set(
        at,
        (target = new WebGLRenderTarget(Math.round(W * at), Math.round(H * at), { type: FloatType })),
      );
    const real = mesh.material;
    mesh.material = countMaterial(real);
    renderer.setRenderTarget(target);
    renderer.setClearColor(0x000000, 0);
    renderer.clear();
    renderer.render(scene, camera);
    const px = new Float32Array(target.width * target.height * 4);
    renderer.readRenderTargetPixels(target, 0, 0, target.width, target.height, px);
    renderer.setRenderTarget(null);
    renderer.setClearColor(0x000000, 1);
    mesh.material.dispose();
    mesh.material = real;
    let shaded = 0,
      blended = 0;
    for (let i = 0; i < px.length; i += 4) ((shaded += px[i]!), (blended += px[i + 1]!));
    return { shaded, blended };
  };

  const results: {
    view: string;
    variant: string;
    ms: number;
    maxDiff: number;
    diffPixels: number;
    lit: number;
    shaded: number;
    blended: number;
  }[] = [];
  for (const view of VIEWS) {
    camera.position.set(...view.eye);
    camera.lookAt(...view.at);
    camera.updateMatrixWorld();
    // Alternate the variants frame by frame, so drift (other work on the machine) hits all of them alike.
    const times = variants.map(() => [] as number[]);
    const use = (v: Variant) => {
      if (mesh) mesh.visible = false;
      mesh = meshFor(v);
      mesh.visible = true;
      scale = v.scale ?? 1;
      Object.assign(mesh.material.defines, v.defines);
      mesh.material.needsUpdate = true;
    };
    for (const v of variants) {
      use(v);
      await timeFrame(); // compile and warm
    }
    for (let f = 0; f < FRAMES; f++)
      for (let k = 0; k < variants.length; k++) {
        use(variants[k]!);
        times[k]!.push(await timeFrame());
      }
    let baseline: Uint8Array | null = null;
    for (let k = 0; k < variants.length; k++) {
      const v = variants[k]!;
      use(v);
      await timeFrame();
      const img = pixels();
      let maxDiff = 0,
        diffPixels = 0,
        lit = 0,
        sq = 0;
      for (let p = 0; p < img.length; p += 4) {
        if (img[p]! + img[p + 1]! + img[p + 2]! > 6) lit++;
        if (!baseline) continue;
        const d = Math.max(
          Math.abs(img[p]! - baseline[p]!),
          Math.abs(img[p + 1]! - baseline[p + 1]!),
          Math.abs(img[p + 2]! - baseline[p + 2]!),
        );
        if (d > 2) diffPixels++;
        for (let c = 0; c < 3; c++) sq += (img[p + c]! - baseline[p + c]!) ** 2;
        maxDiff = Math.max(maxDiff, d);
      }
      baseline ??= img;
      if (q.get('images') && view.name === q.get('images'))
        (window.benchImages ??= {})[v.name] = canvas.toDataURL('image/png');
      const counted = countFragments(scale);
      // Laying the low-resolution image over the frame costs one more fragment per pixel it covers.
      const shaded = counted.shaded + (scale < 1 ? lit : 0),
        blended = counted.blended;
      const sorted = times[k]!.sort((x, y) => x - y);
      const ms = sorted[Math.floor(sorted.length / 2)]!;
      // PSNR over the lit pixels (dB; higher is closer, 40+ is hard to tell apart).
      const mse = sq / Math.max(1, lit * 3);
      const psnr = baseline === img ? 99 : mse === 0 ? 99 : 10 * Math.log10((255 * 255) / mse);
      results.push({
        view: view.name,
        variant: v.name,
        ms,
        maxDiff,
        diffPixels,
        lit: lit / (W * H),
        shaded,
        blended,
        splats: mesh.geometry.instanceCount,
        psnr,
      });
      log(
        `${view.name} | ${v.name}: ${ms.toFixed(1)} ms (median of ${sorted.length}), lit ${((100 * lit) / (W * H)).toFixed(1)}%, max diff ${maxDiff}, ${diffPixels} px differ`,
      );
    }
  }
  window.benchResult = {
    cut: CUT,
    prune: PRUNE,
    size: `${W}x${H}`,
    scan: scan.count,
    set: full,
    drawn: count,
    timer: !!timer,
    results,
  };
}

/**
 * ?stereo=1: the app's LowResSplats for two eyes (6.4 cm apart), both eyes in one multiview draw against
 * one draw per eye. The browser here has OVR_multiview2, not Quest's OCULUS_multiview that three looks
 * for, so this page hands three the one under the other's name (same entry points, same shader directive).
 */
async function stereoCheck(log: (t: string) => void): Promise<void> {
  const problems: string[] = [];
  for (const k of ['error', 'warn'] as const) {
    const orig = console[k].bind(console);
    console[k] = (...a: unknown[]) => (problems.push(a.map(String).join(' ').slice(0, 400)), orig(...a));
  }
  const only = q.get('stereo');
  const getContext = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, ...args: unknown[]) {
    const ctx = (getContext as (...a: unknown[]) => RenderingContext | null).apply(this, args);
    if (ctx && args[0] === 'webgl2' && !(ctx as { __mv?: boolean }).__mv) {
      const gl = ctx as WebGL2RenderingContext & { __mv?: boolean };
      gl.__mv = true;
      const get = gl.getExtension.bind(gl);
      gl.getExtension = ((name: string) =>
        get(name === 'OCULUS_multiview' ? 'OVR_multiview2' : name)) as typeof gl.getExtension;
    }
    return ctx;
  } as typeof getContext;
  const scan = SCAN_URL ? await loadScan(SCAN_URL) : makeScan();
  const data = buildCutData(scan, TO_PLAN, [visWindow], region);
  log(`set: ${(data.length / FLOATS_PER_SPLAT).toLocaleString()} splats`);
  const canvas = document.createElement('canvas');
  document.body.append(canvas);
  const renderer = new WebGLRenderer({ canvas, antialias: false, preserveDrawingBuffer: true });
  renderer.setPixelRatio(1);
  renderer.setSize(W, H, false);
  const gl = renderer.getContext() as WebGL2RenderingContext;
  log(`OCULUS_multiview (aliased): ${renderer.extensions.has('OCULUS_multiview')}`);
  // A timer query must not be running while drawing into a multiview target (INVALID_OPERATION): CPU time + finish then.
  const timer = q.get('timer')
    ? (gl.getExtension('EXT_disjoint_timer_query_webgl2') as { TIME_ELAPSED_EXT: number } | null)
    : null;
  const mesh = new CutSplatMesh(data, false, true);
  mesh.matrixAutoUpdate = false;
  mesh.matrix.fromArray(TO_PLAN);
  mesh.matrixWorldNeedsUpdate = true;
  mesh.updateMatrixWorld(true);
  mesh.material.stencilWrite = false;
  mesh.material.depthTest = false;
  writeClipUniforms(revealClip, [clipWindow]);
  // three defers texture uploads from its multiview pass and never flushes them; the app's renderer (IWSDK)
  // does, this plain one does not, so the data goes up first, as the app does when a set is made.
  mesh.upload(renderer);
  const low = new LowResSplats(0.7);
  low.quad.material.stencilWrite = false;
  low.quad.onBeforeRender = () => {};
  low.show(mesh, true);
  const quadScene = new Scene().add(low.quad);
  const eyes = [0, 1].map(() => {
    const c = new PerspectiveCamera(
      96,
      Math.tan((52 * Math.PI) / 180) / Math.tan((48 * Math.PI) / 180),
      0.05,
      50,
    ) as PerspectiveCamera & { viewport: Vector4 };
    c.viewport = new Vector4(0, 0, W, H);
    return c;
  });
  const both = new ArrayCamera(eyes);
  const quadCamera = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const has = renderer.extensions.has.bind(renderer.extensions);
  const run = async (multiview: boolean) => {
    renderer.extensions.has = (n: string) => (n === 'OCULUS_multiview' ? multiview : has(n));
    const q0 = timer ? gl.createQuery()! : null;
    const t0 = performance.now();
    if (q0) gl.beginQuery(timer!.TIME_ELAPSED_EXT, q0);
    low.prepare(renderer, both);
    if (q0) gl.endQuery(timer!.TIME_ELAPSED_EXT);
    gl.finish();
    let ms = performance.now() - t0;
    if (q0) {
      for (let i = 0; i < 400 && !gl.getQueryParameter(q0, gl.QUERY_RESULT_AVAILABLE); i++)
        await new Promise((r) => setTimeout(r, 5));
      ms = (gl.getQueryParameter(q0, gl.QUERY_RESULT) as number) / 1e6;
    }
    const images = [0, 1].map((e) => {
      low.quad.material.uniforms.eye!.value = e;
      low.quad.material.uniformsNeedUpdate = true;
      renderer.setRenderTarget(null);
      renderer.setClearColor(0x000000, 1);
      renderer.render(quadScene, quadCamera);
      const px = new Uint8Array(W * H * 4);
      gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, px);
      return px;
    });
    const err = gl.getError();
    return { ms, images, pass: String(debugLog.live.splatLowResPass), err, draws: renderer.info.render.calls };
  };
  const compare = (x: Uint8Array, y: Uint8Array) => {
    let sq = 0,
      lit = 0,
      max = 0;
    for (let p = 0; p < x.length; p += 4) {
      if (x[p]! + x[p + 1]! + x[p + 2]! > 6 || y[p]! + y[p + 1]! + y[p + 2]! > 6) lit++;
      for (let c = 0; c < 3; c++) {
        const d = Math.abs(x[p + c]! - y[p + c]!);
        sq += d * d;
        max = Math.max(max, d);
      }
    }
    const mse = sq / Math.max(1, lit * 3);
    return { psnr: mse === 0 ? 99 : 10 * Math.log10((255 * 255) / mse), max, lit: lit / (W * H) };
  };
  const results = [];
  for (const view of VIEWS) {
    for (let i = 0; i < 2; i++) {
      const e = eyes[i]!;
      e.position.set(...view.eye);
      e.lookAt(...view.at);
      e.translateX(i === 0 ? -0.032 : 0.032);
      e.updateMatrixWorld();
    }
    if (only !== 'each') await run(true); // compile and warm
    await run(false);
    const one = await run(true);
    const each = await run(false);
    const oneMs: number[] = [],
      eachMs: number[] = [];
    for (let f = 0; f < FRAMES; f++) {
      oneMs.push((await run(true)).ms);
      eachMs.push((await run(false)).ms);
    }
    const med = (a: number[]) => a.sort((x, y) => x - y)[Math.floor(a.length / 2)]!;
    const r = {
      view: view.name,
      onePass: one.pass,
      perEye: each.pass,
      left: compare(one.images[0]!, each.images[0]!),
      right: compare(one.images[1]!, each.images[1]!),
      eyesDiffer: compare(one.images[0]!, one.images[1]!),
      oneErr: one.err,
      eachErr: each.err,
      oneMs: med(oneMs),
      eachMs: med(eachMs),
    };
    results.push(r);
    log(JSON.stringify(r));
  }
  window.benchResult = { stereo: true, timer: !!timer, results, errors: gl.getError(), problems: problems.slice(0, 8) };
}

(q.get('stereo')
  ? stereoCheck((t) => ((document.getElementById('log')!.textContent += t + '\n'), console.info('[bench] ' + t)))
  : q.get('free')
    ? freeView((t) => ((document.getElementById('log')!.textContent += t + '\n'), console.info('[bench] ' + t)))
    : main()
).catch((e) => {
  window.benchResult = { error: String(e?.stack ?? e) };
});
