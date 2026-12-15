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
  CustomBlending,
  FloatType,
  OneFactor,
  PerspectiveCamera,
  Scene,
  ShaderMaterial,
  WebGLRenderer,
  WebGLRenderTarget,
} from '@iwsdk/core';
import { CutSplatMesh } from '../../src/capture/cut-splat-mesh';
import { revealClip, writeClipUniforms, type ClipWindow } from '../../src/capture/reveal-clip';
import { buildCutData, FLOATS_PER_SPLAT } from '../../src/core/cutSplatData';
import { applyPruneMask, Pruner } from '../../src/core/cutPrune';
import type { DecodedSplats } from '../../src/core/hyperscapeSpz';
import type { VisRegion, VisWindow } from '../../src/core/splatVisibility';

type Variant = { name: string; defines: Record<string, number>; packed?: boolean };
declare global {
  interface Window {
    benchResult?: unknown;
    benchVariants?: Variant[];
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
// The wall along x at z 0: o at x -3, d +x, n = (-d.z, d.x) = +z, so "across" is z. Eyes are on +z.
const outline =
  CUT === 'wall'
    ? [
        { u: 0, v: 0 },
        { u: 6, v: 0 },
        { u: 6, v: 2.4 },
        { u: 0, v: 2.4 },
      ]
    : [
        { u: 2.55, v: 0 },
        { u: 3.45, v: 0 },
        { u: 3.45, v: 2.03 },
        { u: 2.55, v: 2.03 },
      ];
const clipWindow: ClipWindow = { ox: -3, oz: 0, dx: 1, dz: 0, b0: -0.1, b1: 0.1, a0: -0.08, a1: 0.08, outline };
const region: VisRegion = { minX: -3, maxX: 3, minY: 0.7, maxY: 2.1, minZ: 0.1, maxZ: 5 };
const visWindow: VisWindow = { ...clipWindow, eyeSide: 1, eyeRegion: region };

/** Eye positions and where they look. */
const VIEWS: { name: string; eye: [number, number, number]; at: [number, number, number] }[] = [
  { name: 'straight 1.5 m', eye: [0, 1.6, 1.5], at: [0, 1.2, -3] },
  { name: 'straight 3 m', eye: [0, 1.6, 3], at: [0, 1.2, -3] },
  { name: 'oblique 45deg 2 m', eye: [1.5, 1.6, 1.5], at: [-1, 1.2, -1] },
  { name: 'cut at edge of view', eye: [0, 1.6, 2], at: [2.2, 1.4, 0] },
  { name: 'close 0.6 m', eye: [0.2, 1.5, 0.6], at: [0, 1.2, -3] },
];

async function main() {
  const log = (t: string) => ((document.getElementById('log')!.textContent += t + '\n'), console.info('[bench] ' + t));
  let t0 = performance.now();
  const scan = makeScan();
  log(`scan: ${scan.count.toLocaleString()} splats in ${Math.round(performance.now() - t0)} ms`);
  t0 = performance.now();
  let data = buildCutData(scan, IDENTITY, [visWindow], region);
  const full = data.length / FLOATS_PER_SPLAT;
  log(`set: ${full.toLocaleString()} splats in ${Math.round(performance.now() - t0)} ms`);
  if (PRUNE) {
    t0 = performance.now();
    const pruner = new Pruner(data, IDENTITY, [visWindow], region);
    while (!pruner.step());
    const { keep, eyes } = pruner.result();
    if (keep) data = applyPruneMask(data, keep);
    log(
      `pruned: ${(data.length / FLOATS_PER_SPLAT).toLocaleString()} kept from ${eyes} eyes in ${Math.round(performance.now() - t0)} ms`,
    );
  }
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
  // One mesh per data format, alone (without the app's stencil mask and depth passes).
  const meshes = [false, true].map((packed) => {
    const t = performance.now();
    const m = new CutSplatMesh(data.slice(), false, packed);
    log(
      `${packed ? 'packed' : 'float'} mesh: ${(m.bytes / 1048576).toFixed(1)} MB, made in ${Math.round(performance.now() - t)} ms`,
    );
    m.material.stencilWrite = false;
    m.material.depthTest = false;
    m.visible = false;
    scene.add(m);
    return m;
  });
  let mesh = meshes[0]!;
  writeClipUniforms(revealClip, [clipWindow]);
  // Quest 3 eye: 52 x 48 degree half-angles.
  const camera = new PerspectiveCamera(96, Math.tan((52 * Math.PI) / 180) / Math.tan((48 * Math.PI) / 180), 0.05, 50);
  const variants: Variant[] = window.benchVariants ?? [
    { name: 'full kernel for every splat', defines: { EARLY_REJECT: 0, ALPHA_CUTOFF: 1 } },
    { name: 'early skip', defines: { EARLY_REJECT: 1, ALPHA_CUTOFF: 1 } },
    { name: 'early skip, 32 bytes', defines: { EARLY_REJECT: 1, ALPHA_CUTOFF: 1 }, packed: true },
    { name: 'early skip, cutoff 2/255', defines: { EARLY_REJECT: 1, ALPHA_CUTOFF: 2 } },
    { name: 'early skip, cutoff 4/255', defines: { EARLY_REJECT: 1, ALPHA_CUTOFF: 4 } },
  ];

  const timeFrame = async (): Promise<number> => {
    if (!timer) {
      const t = performance.now();
      renderer.render(scene, camera);
      gl.finish();
      return performance.now() - t;
    }
    const query = gl.createQuery()!;
    gl.beginQuery(timer.TIME_ELAPSED_EXT, query);
    renderer.render(scene, camera);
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
  const countFragments = (): { shaded: number; blended: number } => {
    const real = mesh.material;
    mesh.material = countMaterial(real);
    renderer.setRenderTarget(countTarget);
    renderer.setClearColor(0x000000, 0);
    renderer.clear();
    renderer.render(scene, camera);
    const px = new Float32Array(W * H * 4);
    renderer.readRenderTargetPixels(countTarget, 0, 0, W, H, px);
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
      mesh.visible = false;
      mesh = meshes[v.packed ? 1 : 0]!;
      mesh.visible = true;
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
        lit = 0;
      for (let p = 0; p < img.length; p += 4) {
        if (img[p]! + img[p + 1]! + img[p + 2]! > 6) lit++;
        if (!baseline) continue;
        const d = Math.max(
          Math.abs(img[p]! - baseline[p]!),
          Math.abs(img[p + 1]! - baseline[p + 1]!),
          Math.abs(img[p + 2]! - baseline[p + 2]!),
        );
        if (d > 2) diffPixels++;
        maxDiff = Math.max(maxDiff, d);
      }
      baseline ??= img;
      const { shaded, blended } = countFragments();
      const sorted = times[k]!.sort((x, y) => x - y);
      const ms = sorted[Math.floor(sorted.length / 2)]!;
      results.push({ view: view.name, variant: v.name, ms, maxDiff, diffPixels, lit: lit / (W * H), shaded, blended });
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

main().catch((e) => {
  window.benchResult = { error: String(e?.stack ?? e) };
});
