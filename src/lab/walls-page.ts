/**
 * A test on its own page (walls.html), apart from the app: look around and the walls draw themselves. It keeps a
 * recording of the depth pictures, so the finder can be worked on without the headset.
 */
import {
  BufferGeometry, CanvasTexture, Color, DoubleSide, Float32BufferAttribute, Group, Line, LineBasicMaterial, Mesh, MeshBasicMaterial, PlaneGeometry,
  Raycaster, Scene, SphereGeometry, SRGBColorSpace, Vector3, PerspectiveCamera, WebGLRenderer, Quaternion, type Object3D,
} from '@iwsdk/core';
import { strToU8, zipSync } from 'fflate';
import { depthReport, takeDepth, type DepthBinding } from './depth-source.js';
import { decode, rayHitDepth, wallAt as realWallAt, type RawDepth } from './depth-decode.js';
import type { Found, FoundWall } from './wall-finder.js';
import { apart, HandWalls, type HowTaken } from './manual-walls.js';
import { LineFit } from './line-fit.js';
import { FloorLeveller, type FloorSpaceState, type LevelFrame, type LevelSession, type LevelSpace } from '../app/floor-level.js';

const el = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const status = (t: string) => { el('status').textContent = t; };
const feet = (m: number) => { const i = Math.round(m / 0.0254); return `${Math.floor(i / 12)}' ${i % 12}"`; };
const length = (w: FoundWall) => Math.hypot(w.b[0] - w.a[0], w.b[1] - w.a[1]);
const CONTROLLER_TIP = 0.065;
const TEAL = new Color(0x46e2bc), GREY = new Color(0xc9d2dc), WHITE = new Color(0xffffff), GREEN = new Color(0x5ae07a), ORANGE = new Color(0xffa53a);
const cmApart = (m: number | null) => (m === null ? 'no auto wall there' : Math.abs(m) < 0.01 ? 'auto agrees' : `auto ${Math.round(Math.abs(m) * 100)} cm ${m > 0 ? 'in front' : 'behind'}`);
const EVERY_MS = 250, MOST = 900;

interface Taken extends RawDepth { at: number; head: number[] }
const taken: Taken[] = [];
const events: Record<string, unknown>[] = [];
let kept: { x: number; z: number; n: [number, number] }[] = [];
/** Where a pinch hit the drawn wall, where the same ray meets the real surface in the newest depth picture, and the ray. */
const mistakes: { x: number; y: number; z: number; real: { x: number; y: number; z: number } | null; ray: { o: number[]; d: number[] } }[] = [];
let found: Found = { walls: [], ceiling: null, spots: 0 };
let planes: unknown[] = [];
let began = 0;
/** Walls put in by hand, to compare with the ones found by themselves. */
const hand = new HandWalls();

/** Text on a dark card. */
class Card {
  readonly canvas = document.createElement('canvas');
  readonly mesh: Mesh<PlaneGeometry, MeshBasicMaterial>;
  private readonly texture: CanvasTexture;
  private drawn = '';
  constructor(readonly w: number, readonly h: number, meters: number, order: number) {
    this.canvas.width = w; this.canvas.height = h;
    this.texture = new CanvasTexture(this.canvas);
    this.texture.colorSpace = SRGBColorSpace;
    this.mesh = new Mesh(new PlaneGeometry(meters, (meters * h) / w), new MeshBasicMaterial({ map: this.texture, transparent: true, depthTest: false, depthWrite: false, toneMapped: false }));
    this.mesh.renderOrder = order;
  }
  draw(key: string, paint: (c: CanvasRenderingContext2D) => void): void {
    if (key === this.drawn) return;
    this.drawn = key;
    const c = this.canvas.getContext('2d')!;
    c.clearRect(0, 0, this.w, this.h);
    paint(c);
    this.texture.needsUpdate = true;
  }
}
const box = (c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number, fill: string) => { c.beginPath(); c.roundRect(x, y, w, h, r); c.fillStyle = fill; c.fill(); };

const BUTTONS = [{ id: 'mark', x: 30, w: 230, text: 'Fix a wall' }, { id: 'how', x: 275, w: 230, text: 'Touch' }, { id: 'undo', x: 520, w: 230, text: 'Undo' }, { id: 'finish', x: 765, w: 229, text: 'Finish' }] as const;

async function start(): Promise<void> {
  el<HTMLButtonElement>('start').disabled = true;
  const xr = navigator.xr;
  if (!xr || !(await xr.isSessionSupported('immersive-ar').catch(() => false))) return status('Open this page in the browser on your Quest.');
  const canvas = document.createElement('canvas');
  const g = canvas.getContext('webgl2', { xrCompatible: true, alpha: true, antialias: true }) as WebGL2RenderingContext;
  const renderer = new WebGLRenderer({ canvas, context: g, alpha: true, antialias: true });
  renderer.setClearAlpha(0);
  renderer.xr.enabled = true;
  // Like the app: an unbounded space, so Quest asks for no boundary and draws none. Its floor is at 0 as well.
  const session = await xr.requestSession('immersive-ar', {
    requiredFeatures: ['local-floor'],
    optionalFeatures: ['unbounded', 'depth-sensing', 'plane-detection', 'mesh-detection', 'hand-tracking', 'layers'],
    depthSensing: { usagePreference: ['gpu-optimized', 'cpu-optimized'], dataFormatPreference: ['float32', 'unsigned-short', 'luminance-alpha'] },
  } as unknown as XRSessionInit);
  const unbounded = !!(session as unknown as { enabledFeatures?: string[] }).enabledFeatures?.includes('unbounded');
  renderer.xr.setReferenceSpaceType(unbounded ? 'unbounded' : 'local-floor');
  depthReport.space = unbounded ? 'unbounded' : 'local-floor';
  // An unbounded space's origin is where the head started, not on the floor: like the app, shift it onto the
  // session's local-floor so y = 0 is the floor, still with no boundary. Nothing is taken until that is done.
  const levelState: FloorSpaceState = { session: null, ready: false, resets: 0, localFloor: null };
  const leveller = new FloorLeveller({
    getReferenceSpace: () => renderer.xr.getReferenceSpace() as unknown as LevelSpace | null,
    setReferenceSpace: (space) => renderer.xr.setReferenceSpace(space as unknown as XRReferenceSpace),
    offset: (base, t) => { const q = t as unknown as XRRigidTransform; return (base as unknown as XRReferenceSpace).getOffsetReferenceSpace(new XRRigidTransform(q.position, q.orientation)) as unknown as LevelSpace; },
    status: (text) => { depthReport.space = text; },
    log: (message) => console.info(message),
  }, levelState);
  began = performance.now();
  const worker = new Worker(new URL('./wall-finder.worker.ts', import.meta.url), { type: 'module' });
  let busy = false, trouble = '', took = 0;
  worker.onmessage = (e: MessageEvent<{ found?: Found; ms?: number; flip?: boolean; up?: number; down?: number }>) => {
    busy = false;
    if (!e.data.found) return;
    found = e.data.found;
    took = e.data.ms ?? 0;
    Object.assign(depthReport, { flip: e.data.flip, upVotes: e.data.up, downVotes: e.data.down });
    redraw = true;
  };
  worker.onerror = (e) => { trouble = e.message || 'the wall finder stopped'; };

  const scene = new Scene(), camera = new PerspectiveCamera();
  let redraw = false, marking = false, aimed = -1, ended = false;
  /** A short answer to the last pinch, shown for a few seconds. */
  let said: { text: string; at: number } | null = null;
  const shape = (opacity: number, order: number) => {
    const m = new Mesh(new BufferGeometry(), new MeshBasicMaterial({ vertexColors: true, transparent: true, opacity, depthTest: false, depthWrite: false, side: DoubleSide, toneMapped: false }));
    m.renderOrder = order; m.frustumCulled = false; scene.add(m);
    return m;
  };
  const fill = shape(0.24, 1), edges = shape(0.95, 2), handFill = shape(0.16, 1), handEdges = shape(0.95, 3);
  let how: HowTaken = 'touch';
  /** Line mode: the line being gathered as you look along a wall, and the one shown where you aim before that. */
  let gather: LineFit | null = null, preview: LineFit | null = null, previewAt = 0;
  // Seen from either side: from the room you look at its back.
  const lineMesh = new Mesh(new BufferGeometry(), new MeshBasicMaterial({ color: 0xffffff, depthTest: false, transparent: true, opacity: 0.95, side: DoubleSide }));
  lineMesh.renderOrder = 7; lineMesh.visible = false; scene.add(lineMesh);
  const showLine = (f: LineFit | null, color: number) => {
    lineMesh.visible = !!f && f.span() > 0;
    if (!f || !lineMesh.visible) return;
    const l = f.line(), lift = 0.015, e = 0.02, y = f.h;
    const ax = l.a[0] + l.n[0] * lift, az = l.a[1] + l.n[1] * lift, bx = l.b[0] + l.n[0] * lift, bz = l.b[1] + l.n[1] * lift;
    lineMesh.geometry.dispose();
    lineMesh.geometry = new BufferGeometry();
    lineMesh.geometry.setAttribute('position', new Float32BufferAttribute([ax, y - e, az, bx, y - e, bz, bx, y + e, bz, ax, y - e, az, bx, y + e, bz, ax, y + e, az], 3));
    (lineMesh.material as MeshBasicMaterial).color.setHex(color);
  };
  /** Where the hand aims, as the start of a line: the real surface and the wall's facing there. */
  const lineStart = (): LineFit | null => {
    const t = realAt();
    if (t === null || !newest) return null;
    const real = o.clone().addScaledVector(d, t), fit = realWallAt(newest, real.toArray(), o.toArray());
    if (!fit) return null;
    const f = new LineFit([real.x, real.y, real.z], fit.n);
    f.add(newest);
    return f;
  };
  const handLabels = Array.from({ length: 8 }, () => { const c = new Card(640, 112, 0.52, 5); c.mesh.visible = false; scene.add(c.mesh); return c; });
  const handDots = new Group(); scene.add(handDots);
  const panel = new Card(1024, 420, 0.56, 10);
  scene.add(panel.mesh);
  const labels = Array.from({ length: 12 }, () => { const c = new Card(512, 112, 0.42, 5); c.mesh.visible = false; scene.add(c.mesh); return c; });
  const dots = new Group(); scene.add(dots);
  const hands = [0, 1].map((i) => {
    const c = renderer.xr.getController(i);
    const ray = new Line(new BufferGeometry().setFromPoints([new Vector3(), new Vector3(0, 0, -1)]), new LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.6, depthTest: false }));
    ray.renderOrder = 11; ray.scale.z = 0.6;
    c.add(ray); scene.add(c); c.visible = false;
    c.addEventListener('connected' as never, (e: { data: XRInputSource }) => { c.userData.src = e.data; });
    c.addEventListener('disconnected' as never, () => { c.userData.src = null; });
    return c;
  });
  const handJoints = [0, 1].map((i) => { const h = renderer.xr.getHand(i); scene.add(h); return h; });
  const tipOf = (i: number) => {
    const j = (handJoints[i] as unknown as { joints: Record<string, Object3D | undefined> }).joints['index-finger-tip'];
    return j && j.visible && hands[i]!.userData.src?.hand ? new Vector3().setFromMatrixPosition(j.matrixWorld) : null;
  };
  /** What a touch takes: the controller's tip, or a fingertip, of the other hand when the pinching hand is a hand. */
  const touchPoint = (i: number): { p: Vector3; by: string } | null => {
    // The controller's tracking point is inside it; its front tip is about 6.5 cm further along where it points
    // (measured from touches against walls found by Line, Dec 29).
    if (!hands[i]!.userData.src?.hand) { cast(hands[i]!); return { p: o.clone().addScaledVector(d, CONTROLLER_TIP), by: 'controller tip' }; }
    const other = tipOf(1 - i);
    if (other) return { p: other, by: 'other fingertip' };
    return null;
  };
  const tip = new Mesh(new SphereGeometry(0.009), new MeshBasicMaterial({ color: 0xffffff, depthTest: false }));
  /** The newest depth picture, read once when it arrives: what the pointer meets while marking. */
  let newest: ReturnType<typeof decode> | null = null;
  const ro = [0, 0, 0], rd = [0, 0, 0];
  /** How far along the hand's ray the real surface is in the newest depth picture: tables, chairs, walls alike. */
  const realAt = () => {
    if (!newest) return null;
    ro[0] = o.x; ro[1] = o.y; ro[2] = o.z; rd[0] = d.x; rd[1] = d.y; rd[2] = d.z;
    return rayHitDepth(newest, ro, rd);
  };
  tip.renderOrder = 12; tip.visible = false; scene.add(tip);

  const isKept = (w: FoundWall) => kept.some((k) => k.n[0] * w.n[0] + k.n[1] * w.n[1] > 0.9 && near(w, k.x, k.z));
  const near = (w: FoundWall, x: number, z: number) => {
    const l = length(w) || 1, ux = (w.b[0] - w.a[0]) / l, uz = (w.b[1] - w.a[1]) / l, dx = x - w.a[0], dz = z - w.a[1];
    return Math.abs(dx * w.n[0] + dz * w.n[1]) < 0.25 && dx * ux + dz * uz > -0.2 && dx * ux + dz * uz < l + 0.2;
  };
  const ray = new Raycaster(), o = new Vector3(), d = new Vector3(), q = new Quaternion(), p = new Vector3();
  const cast = (hand: Object3D) => { o.setFromMatrixPosition(hand.matrixWorld); d.set(0, 0, -1).applyQuaternion(hand.getWorldQuaternion(q)); };
  const button = () => {
    ray.set(o, d);
    const uv = ray.intersectObject(panel.mesh)[0]?.uv;
    if (!uv) return null;
    const x = uv.x * 1024, y = (1 - uv.y) * 420;
    return (y > 260 && y < 390 && BUTTONS.find((b) => x > b.x && x < b.x + b.w)?.id) || 'panel';
  };
  const wallAt = (): { i: number; t: number } | null => {
    let best: { i: number; t: number } | null = null;
    found.walls.forEach((w, i) => {
      const s = d.x * w.n[0] + d.z * w.n[1];
      if (s > -0.05) return;
      const t = ((w.a[0] - o.x) * w.n[0] + (w.a[1] - o.z) * w.n[1]) / s;
      if (t < 0.1 || (best && t > best.t)) return;
      const l = length(w) || 1, x = o.x + d.x * t, y = o.y + d.y * t, z = o.z + d.z * t;
      const along = ((x - w.a[0]) * (w.b[0] - w.a[0]) + (z - w.a[1]) * (w.b[1] - w.a[1])) / l;
      if (along > -0.1 && along < l + 0.1 && y > 0 && y < w.top + 0.1) best = { i, t };
    });
    return best;
  };
  for (const hand_ of hands) hand_.addEventListener('select' as never, () => {
    cast(hand_);
    const b = button(), at = Math.round(performance.now() - began);
    if (b === 'finish') return void session.end();
    if (b === 'mark') { marking = !marking; return; }
    if (b === 'how') {
      how = how === 'touch' ? 'point' : how === 'point' ? 'line' : 'touch';
      gather = null; preview = null; lineMesh.visible = false;
      said = { text: how === 'touch' ? 'Touch: put a controller tip, or a fingertip, on the wall' : how === 'point' ? 'Point: aim at a bare part of the wall and pinch' : 'Line: aim at the wall above anything in front of it, then pinch', at: performance.now() };
      return;
    }
    if (b === 'undo' && gather) { gather = null; lineMesh.visible = false; said = { text: 'Line dropped', at: performance.now() }; return; }
    if (b === 'undo') { if (hand.count) { hand.undo(); events.push({ at, undo: true }); redraw = true; said = { text: 'Took back the last one', at: performance.now() }; } return; }
    // While marking, pointing down past the panel at a table must not count as pressing the panel.
    if (b && !(marking && b === 'panel')) return;
    const hit = wallAt();
    if (marking) {
      const t = hit?.t ?? 2;
      const at3 = (k: number) => ({ x: o.x + d.x * k, y: o.y + d.y * k, z: o.z + d.z * k });
      // The real surface along the same ray, from the newest depth picture, apart from the walls the finder drew.
      const last = taken[taken.length - 1];
      const tr = realAt();
      const real = tr === null ? null : at3(tr);
      const spot = { ...at3(t), real, ray: { o: o.toArray(), d: d.toArray() } };
      mistakes.push(spot);
      const dot = new Mesh(new SphereGeometry(0.04), new MeshBasicMaterial({ color: 0xff5a5a, depthTest: false }));
      dot.renderOrder = 6; dot.position.set(spot.x, spot.y, spot.z); dots.add(dot);
      if (real) {
        // Green: where the headset's depth says the real surface is along that ray.
        const g2 = new Mesh(new SphereGeometry(0.03), new MeshBasicMaterial({ color: 0x5ae07a, depthTest: false }));
        g2.renderOrder = 6; g2.position.set(real.x, real.y, real.z); dots.add(g2);
      }
      // Fixing: the wall through that spot is where it really is, whatever stands in front of it.
      const fit = real && newest ? realWallAt(newest, [real.x, real.y, real.z], o.toArray()) : null;
      if (fit) {
        worker.postMessage({ pin: { x: fit.at[0], z: fit.at[2], nx: fit.n[0], nz: fit.n[1] } });
        said = { text: 'Moved it to where you pointed', at: performance.now() };
      } else said = { text: real ? 'No flat wall there: point at a bare part of it' : 'Hold still a moment, then point again', at: performance.now() };
      events.push({ at, mistake: spot, pin: fit, pictureAt: last?.at, found: structuredClone(found.walls) });
      if (fit) marking = false;
      return;
    }
    // By hand: a touch or a pinch says where a wall is.
    const i = hands.indexOf(hand_);
    const eye = new Vector3().setFromMatrixPosition(renderer.xr.getCamera().matrixWorld);
    const tr = realAt(), raw = { o: o.toArray(), d: d.toArray(), along: tr, byHand: !!hand_.userData.src?.hand };
    let at3: Vector3, n: [number, number] | null = null, fit: ReturnType<typeof realWallAt> = null, by = 'ray', lined: unknown = null;
    if (how === 'line' && !gather) {
      gather = lineStart();
      if (!gather) { said = { text: 'No flat wall there: aim at a bare part of it', at: performance.now() }; return; }
      events.push({ at, lineStart: { at: [o.x, gather.h, o.z], raw } });
      showLine(gather, 0xffe14a);
      return;
    }
    if (how === 'line' && gather) {
      if (gather.span() < 0.6) { said = { text: 'Look left and right along the wall a bit more', at: performance.now() }; return; }
      const l = gather.line();
      at3 = new Vector3(l.at[0], gather.h, l.at[1]); n = l.n; by = 'line';
      lined = { ...l, h: gather.h, span: gather.span(), pictures: gather.pictures, a: gather.a, b: gather.b };
      gather = null; lineMesh.visible = false;
    } else if (how === 'touch') {
      const tp = touchPoint(i);
      if (!tp) { said = { text: 'Touch the wall with a fingertip, then pinch with your other hand', at: performance.now() }; return; }
      at3 = tp.p; by = tp.by;
      // Which way the wall faces: from the depth around the touch, else from where you stand.
      fit = newest ? realWallAt(newest, at3.toArray(), eye.toArray(), 0.35) : null;
      n = fit ? fit.n : null;
      if (!n) { const h = Math.hypot(eye.x - at3.x, eye.z - at3.z) || 1; n = [(eye.x - at3.x) / h, (eye.z - at3.z) / h]; }
    } else {
      if (tr === null) { said = { text: 'Hold still a moment, then point again', at: performance.now() }; return; }
      const real = o.clone().addScaledVector(d, tr);
      fit = newest ? realWallAt(newest, real.toArray(), o.toArray()) : null;
      if (!fit) { said = { text: 'No flat wall there: point at a bare part of it', at: performance.now() }; return; }
      at3 = new Vector3(...fit.at); n = fit.n;
    }
    const k = hand.add({ x: at3.x, z: at3.z, nx: n[0], nz: n[1], how });
    events.push({ at, hand: { how, by, p: at3.toArray(), n, fit, lined, raw, wall: k, pictureAt: taken[taken.length - 1]?.at, found: structuredClone(found.walls) } });
    said = { text: k < 0 ? 'Now touch the other end of this wall' : `Wall ${k + 1}: ${cmApart(apart(hand.walls[k]!, found.walls))}`, at: performance.now() };
    redraw = true;
  });

  const paint = () => {
    const fp: number[] = [], fc: number[] = [], ep: number[] = [], ec: number[] = [];
    const quad = (pos: number[], col: number[], c: Color, v: number[]) => {
      pos.push(v[0]!, v[1]!, v[2]!, v[3]!, v[4]!, v[5]!, v[6]!, v[7]!, v[8]!, v[0]!, v[1]!, v[2]!, v[6]!, v[7]!, v[8]!, v[9]!, v[10]!, v[11]!);
      for (let i = 0; i < 6; i++) col.push(c.r, c.g, c.b);
    };
    found.walls.forEach((w, i) => {
      const keep = isKept(w) || !!w.pinned, c = keep ? TEAL : GREY, l = length(w) || 1, ux = (w.b[0] - w.a[0]) / l, uz = (w.b[1] - w.a[1]) / l;
      const lift = 0.01, at = (t: number) => [w.a[0] + ux * t + w.n[0] * lift, w.a[1] + uz * t + w.n[1] * lift] as const;
      const flat = (pos: number[], col: number[], t0: number, t1: number, y0: number, y1: number) => { const [ax, az] = at(t0), [bx, bz] = at(t1); quad(pos, col, c, [ax, y0, az, bx, y0, bz, bx, y1, bz, ax, y1, az]); };
      if (keep || i === aimed) {
        // Filled around its openings.
        let t = 0;
        for (const k of w.openings) { flat(fp, fc, t, k.from, 0, w.top); flat(fp, fc, k.from, k.to, k.top, w.top); if (k.bottom > 0.3) flat(fp, fc, k.from, k.to, 0, k.bottom); t = k.to; }
        flat(fp, fc, t, l, 0, w.top);
      }
      const e = keep || i === aimed ? 0.028 : 0.014;
      flat(ep, ec, 0, l, w.top - e, w.top);
      flat(ep, ec, 0, l, 0, e);
      w.ends.forEach((kind, k) => {
        const t = k ? l : 0, s = k ? 1 : -1;
        if (kind !== 'unseen') return flat(ep, ec, k ? l - e : 0, k ? l : e, 0, w.top);
        // Not seen to stop: it trails off in dashes.
        for (let j = 0; j < 4; j++) for (const y of [0, w.top - e]) flat(ep, ec, t + s * (0.08 + j * 0.16), t + s * (0.16 + j * 0.16), y, y + e);
      });
      for (const k of w.openings) {
        flat(ep, ec, k.from, k.from + e, k.bottom, k.top); flat(ep, ec, k.to - e, k.to, k.bottom, k.top); flat(ep, ec, k.from, k.to, k.top - e, k.top);
        if (k.bottom > 0.3) flat(ep, ec, k.from, k.to, k.bottom, k.bottom + e);
      }
    });
    for (const [m, pos, col] of [[fill, fp, fc], [edges, ep, ec]] as const) {
      m.geometry.dispose();
      m.geometry = new BufferGeometry();
      m.geometry.setAttribute('position', new Float32BufferAttribute(pos, 3));
      m.geometry.setAttribute('color', new Float32BufferAttribute(col, 3));
    }
    // Walls put in by hand: orange, floor to ceiling, with their corners.
    const hp: number[] = [], hc: number[] = [], hep: number[] = [], hec: number[] = [];
    const top = found.ceiling ?? 2.4, segs = hand.segments();
    for (const g of segs) {
      const w = hand.walls[g.wall]!, lift = 0.02, ax = g.a[0] + w.n[0] * lift, az = g.a[1] + w.n[1] * lift, bx = g.b[0] + w.n[0] * lift, bz = g.b[1] + w.n[1] * lift;
      const l = Math.hypot(bx - ax, bz - az) || 1, ux = (bx - ax) / l, uz = (bz - az) / l, e = 0.03;
      quad(hp, hc, ORANGE, [ax, 0, az, bx, 0, bz, bx, top, bz, ax, top, az]);
      for (const y of [0, top - e]) quad(hep, hec, ORANGE, [ax, y, az, bx, y, bz, bx, y + e, bz, ax, y + e, az]);
      g.ends.forEach((met, k) => {
        if (!met) return;
        const [px, pz] = k ? [bx - ux * e, bz - uz * e] : [ax, az];
        quad(hep, hec, ORANGE, [px, 0, pz, px + ux * e, 0, pz + uz * e, px + ux * e, top, pz + uz * e, px, top, pz]);
      });
    }
    for (const [m, pos, col] of [[handFill, hp, hc], [handEdges, hep, hec]] as const) {
      m.geometry.dispose();
      m.geometry = new BufferGeometry();
      m.geometry.setAttribute('position', new Float32BufferAttribute(pos, 3));
      m.geometry.setAttribute('color', new Float32BufferAttribute(col, 3));
    }
    handDots.clear();
    for (const c of [...hand.walls.flatMap((w) => w.captures), ...(hand.pending ? [hand.pending] : [])]) {
      const m = new Mesh(new SphereGeometry(0.025), new MeshBasicMaterial({ color: c.how === 'touch' ? 0xffa53a : 0xffd27a, depthTest: false }));
      m.renderOrder = 6; m.position.set(c.x, 1.2, c.z); handDots.add(m);
    }
    handLabels.forEach((c, i) => {
      const g = segs[i];
      c.mesh.visible = !!g;
      if (!g) return;
      const w = hand.walls[g.wall]!, text = `${feet(Math.hypot(g.b[0] - g.a[0], g.b[1] - g.a[1]))}${g.ends[0] && g.ends[1] ? '' : '?'} · ${cmApart(apart(w, found.walls))}`;
      c.draw(text, (g2) => { g2.font = '600 44px system-ui, sans-serif'; const tw = Math.min(630, g2.measureText(text).width + 60); box(g2, (640 - tw) / 2, 6, tw, 100, 34, 'rgba(70,40,10,.93)'); g2.fillStyle = '#fff4e6'; g2.textAlign = 'center'; g2.textBaseline = 'middle'; g2.fillText(text, 320, 58, 600); });
      c.mesh.position.set((g.a[0] + g.b[0]) / 2 + w.n[0] * 0.06, 1.9, (g.a[1] + g.b[1]) / 2 + w.n[1] * 0.06);
      c.mesh.rotation.set(0, Math.atan2(w.n[0], w.n[1]), 0);
    });
    const named = found.walls.filter((w, i) => i === aimed || isKept(w)).slice(0, labels.length);
    labels.forEach((c, i) => {
      const w = named[i];
      c.mesh.visible = !!w;
      if (!w) return;
      const text = feet(length(w)) + (w.ends.includes('unseen') ? ' so far' : '');
      c.draw(text, (g2) => { g2.font = '600 58px system-ui, sans-serif'; const tw = g2.measureText(text).width + 60; box(g2, (512 - tw) / 2, 6, tw, 100, 34, 'rgba(18,28,28,.93)'); g2.fillStyle = '#f5fffa'; g2.textAlign = 'center'; g2.textBaseline = 'middle'; g2.fillText(text, 256, 58); });
      c.mesh.position.set((w.a[0] + w.b[0]) / 2 + w.n[0] * 0.05, 1.5, (w.a[1] + w.b[1]) / 2 + w.n[1] * 0.05);
      c.mesh.rotation.set(0, Math.atan2(w.n[0], w.n[1]), 0);
    });
  };

  // Turning fast, the picture and the head's place no longer go together.
  const was = new Quaternion(), wasAt = new Vector3(), is = new Quaternion(), isAt = new Vector3();
  let steady = false, hurried = 0, before = 0, last = -1e9, none = 0, seenDepth = false, placed = false;
  const head = new Vector3(), want = new Vector3(), look = new Vector3();
  renderer.setAnimationLoop((now, frame) => {
    if (!frame || ended) return;
    leveller.update(session as unknown as LevelSession, frame as unknown as LevelFrame);
    const ref = renderer.xr.getReferenceSpace()!, viewer = frame.getViewerPose(ref);
    const view = viewer?.views[0];
    if (viewer) {
      const { orientation: r, position: s } = viewer.transform;
      is.set(r.x, r.y, r.z, r.w); isAt.set(s.x, s.y, s.z);
      const dt = Math.max(0.001, (now - before) / 1000);
      before = now;
      steady = is.angleTo(was) / dt < 1.3 && isAt.distanceTo(wasAt) / dt < 1.3;
      if (!steady) hurried = now;
      was.copy(is); wasAt.copy(isAt);
    }
    if (view && steady && levelState.ready && now - last > EVERY_MS) {
      last = now;
      const job = takeDepth(g, session, frame, view, (renderer.xr as unknown as { getBinding(): DepthBinding | null }).getBinding());
      if (!job) none++;
      else {
        seenDepth = true;
        const at = Math.round(performance.now() - began), pose = Array.from(viewer!.transform.matrix);
        job.then((f) => {
          // Four minutes is plenty to work from; the finding goes on.
          if (taken.length < MOST) taken.push({ ...f, at, head: pose });
          newest = decode(f, depthReport.flip !== false);
          if (gather) { gather.add(newest); showLine(gather, gather.span() >= 1 ? 0xffa53a : 0xffe14a); }
          if (!busy) { busy = true; worker.postMessage(f); }
        }).catch((e: Error) => { none++; trouble = e.message; });
      }
      const detected = (frame as unknown as { detectedPlanes?: Set<{ planeSpace: XRSpace; polygon: DOMPointReadOnly[]; semanticLabel?: string }> }).detectedPlanes;
      if (detected?.size && detected.size !== planes.length) planes = [...detected].map((s) => ({ label: s.semanticLabel, pose: Array.from(frame.getPose(s.planeSpace, ref)?.transform.matrix ?? []), polygon: s.polygon.map((k) => [k.x, k.y, k.z]) }));
    }
    const eye = renderer.xr.getCamera();
    head.setFromMatrixPosition(eye.matrixWorld);
    look.set(0, 0, -1).applyQuaternion(eye.getWorldQuaternion(q)); look.y = 0; look.normalize();
    // The card stays put until you turn away from it, then comes along.
    want.copy(head).addScaledVector(look, 0.95); want.y = head.y - 0.42;
    p.copy(panel.mesh.position).sub(head); p.y = 0; p.normalize();
    if (!placed || p.dot(look) < 0.72 || panel.mesh.position.distanceTo(want) > 1.2) { panel.mesh.userData.go = true; if (!placed) panel.mesh.position.copy(want); placed = true; }
    if (panel.mesh.userData.go) { panel.mesh.position.lerp(want, 0.12); if (panel.mesh.position.distanceTo(want) < 0.03) panel.mesh.userData.go = false; }
    panel.mesh.lookAt(head);

    let over: string | null = null, now_ = -1;
    tip.visible = false;
    for (const hand of hands) {
      if (!hand.visible) continue;
      cast(hand);
      let b = button();
      if (marking && b === 'panel') b = null;
      const hit = b ? null : wallAt();
      if (b) { over = b; ray.set(o, d); tip.position.copy(ray.intersectObject(panel.mesh)[0]!.point); tip.visible = true; tip.material.color.copy(WHITE); }
      else if (marking) {
        // Marking: the pointer sits on the real surface (green), whatever it is, not on the drawn walls.
        const t = realAt();
        if (t !== null) { tip.position.copy(o).addScaledVector(d, t); tip.visible = true; tip.material.color.copy(GREEN); }
      } else if (how === 'line') {
        // Line: before a pinch, a white line shows the wall at the height you aim at.
        const t = realAt();
        if (t !== null) { tip.position.copy(o).addScaledVector(d, t); tip.visible = true; tip.material.color.copy(ORANGE); }
        if (!gather && now - previewAt > 150) { previewAt = now; preview = lineStart(); showLine(preview, 0xffffff); }
      } else if (how === 'touch') {
        // Touching: the dot sits where a touch would be taken.
        const tp = touchPoint(hands.indexOf(hand));
        if (tp) { tip.position.copy(tp.p); tip.visible = true; tip.material.color.copy(ORANGE); }
      } else {
        const t = realAt();
        if (t !== null) { tip.position.copy(o).addScaledVector(d, t); tip.visible = true; tip.material.color.copy(ORANGE); }
        if (hit) now_ = hit.i;
      }
    }
    if (now_ !== aimed) { aimed = now_; redraw = true; }
    if (redraw) { redraw = false; paint(); }
    // Lengths stay readable from across the room.
    for (const c of [...labels, ...handLabels]) if (c.mesh.visible) c.mesh.scale.setScalar(Math.max(1, c.mesh.position.distanceTo(head) / 1.5));
    const done = found.walls.filter((w) => !w.ends.includes('unseen')).length, secs = Math.floor((performance.now() - began) / 1000);
    const line1 = !seenDepth ? (none > 12 ? 'This headset gives no depth here' : 'Starting...') : now - hurried < 700 && now - last > 900 ? 'Turn a little slower' : found.walls.length ? `${found.walls.length} walls found, ${done} with both ends` : 'Look around slowly';
    const line2 = trouble ? `Trouble: ${trouble}` : said && performance.now() - said.at < 3500 ? said.text : marking ? 'Point at the real wall, above anything in front of it, and pinch' : how === 'line' ? (gather ? `Look left and right along it: ${feet(gather.span())} so far. Pinch to lock it.` : `By hand, ${hand.walls.length} walls: aim above anything in front of a wall, pinch, look along it`) : how === 'touch' ? `By hand, ${hand.walls.length} walls: touch each wall in turn, going round` : `By hand, ${hand.walls.length} walls: point at each wall in turn, going round`;
    panel.draw([line1, line2, over, marking, how, !!gather, secs >> 1].join('|'), (c) => {
      box(c, 0, 0, 1024, 420, 44, 'rgba(24,27,31,.94)');
      c.textBaseline = 'middle'; c.textAlign = 'left';
      c.fillStyle = '#fff'; c.font = '600 58px system-ui, sans-serif'; c.fillText(line1, 44, 80, 930);
      c.fillStyle = '#b9c0c8'; c.font = '40px system-ui, sans-serif'; c.fillText(line2, 44, 165, 930);
      c.font = '28px system-ui, sans-serif'; c.fillText(`${secs} s, ${taken.length} pictures`, 44, 222);
      c.textAlign = 'center'; c.font = '600 40px system-ui, sans-serif';
      for (const b of BUTTONS) {
        const on = b.id === 'mark' && marking;
        box(c, b.x, 262, b.w, 126, 60, on ? '#c94b4b' : over === b.id ? '#5b6570' : b.id === 'finish' ? '#2f9f83' : b.id === 'how' ? '#a8641e' : '#3b4148');
        c.fillStyle = '#fff'; c.fillText(on ? 'Cancel' : b.id === 'how' ? (how === 'touch' ? 'Touch' : how === 'point' ? 'Point' : 'Line') : b.id === 'undo' && gather ? 'Drop line' : b.text, b.x + b.w / 2, 326, b.w - 24);
      }
    });
    renderer.render(scene, camera);
  });
  session.addEventListener('end', () => {
    ended = true;
    renderer.setAnimationLoop(null);
    Object.assign(depthReport, { trouble, none, findMs: Math.round(took), ua: navigator.userAgent, features: (session as unknown as { enabledFeatures?: string[] }).enabledFeatures });
    worker.terminate();
    renderer.dispose();
    finish((w) => isKept(w) || !!w.pinned);
  });
  await renderer.xr.setSession(session);
  (window as unknown as { __walls: unknown }).__walls = { get found() { return found; }, get kept() { return kept; }, taken, depthReport, session };
  status('');
}

function finish(isKept: (w: FoundWall) => boolean): void {
  el('result').hidden = false;
  el<HTMLButtonElement>('start').disabled = false;
  el('start').textContent = 'Start again';
  el('start').onclick = () => location.reload();
  const ws = found.walls, all = ws.flatMap((w) => [w.a, w.b]);
  if (!ws.length) el('map').innerHTML = '<p>No walls were found. The recording will show why.</p>';
  else {
    const x0 = Math.min(...all.map((v) => v[0])) - 0.6, x1 = Math.max(...all.map((v) => v[0])) + 0.6, z0 = Math.min(...all.map((v) => v[1])) - 0.6, z1 = Math.max(...all.map((v) => v[1])) + 0.6;
    el('map').innerHTML = `<svg viewBox="${x0} ${z0} ${x1 - x0} ${z1 - z0}" role="img" aria-label="Walls found, from above">${ws.map((w) => {
      const c = isKept(w) ? '#46e2bc' : '#8a939d';
      return `<line x1="${w.a[0]}" y1="${w.a[1]}" x2="${w.b[0]}" y2="${w.b[1]}" stroke="${c}" stroke-width=".07"${w.ends.includes('unseen') ? ' stroke-dasharray=".2 .1"' : ''}/><text x="${(w.a[0] + w.b[0]) / 2 + w.n[0] * 0.25}" y="${(w.a[1] + w.b[1]) / 2 + w.n[1] * 0.25}" font-size=".2" text-anchor="middle" fill="#e9ebee">${feet(length(w))}</text>`;
    }).join('')}${hand.segments().map((g) => `<line x1="${g.a[0]}" y1="${g.a[1]}" x2="${g.b[0]}" y2="${g.b[1]}" stroke="#ffa53a" stroke-width=".04"/>`).join('')}${mistakes.map((m) => `<circle cx="${m.x}" cy="${m.z}" r=".1" fill="#ff5a5a"/>`).join('')}</svg>`;
  }
  const byHand = hand.walls.map((w, i) => `wall ${i + 1}: ${cmApart(apart(w, ws))}`).join(', ');
  el('summary').textContent = `${ws.length} walls found, ${hand.walls.length} put in by hand (orange)${byHand ? ` — ${byHand}` : ''}. ${mistakes.length} fixed${found.ceiling ? `, ceiling ${feet(found.ceiling)}` : ''}. ${taken.length} depth pictures. Type any tape measurements in the notes.`;
  el('download').onclick = () => save();
}

function save(): void {
  const one = taken[0], bytes = new Uint8Array(taken.reduce((n, f) => n + f.rgba.length, 0));
  let at = 0;
  const pictures = taken.map(({ rgba, ...rest }) => { bytes.set(rgba, at); const start = at; at += rgba.length; return { ...rest, far: String(rest.far), start }; });
  const meta = { made: new Date().toISOString(), report: depthReport, size: one && [one.width, one.height], notes: el<HTMLTextAreaElement>('notes').value, found, kept, mistakes, hand: { walls: hand.walls, segments: hand.segments(), apart: hand.walls.map((w) => apart(w, found.walls)) }, events, planes, pictures };
  const url = URL.createObjectURL(new Blob([zipSync({ 'walls.json': strToU8(JSON.stringify(meta)), 'depth.bin': bytes }, { level: 6 }) as Uint8Array<ArrayBuffer>], { type: 'application/zip' }));
  const a = document.createElement('a');
  a.href = url; a.download = `wall-test-${new Date().toISOString().slice(0, 16).replace(/[T:]/g, '-')}.zip`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  status('Saved to your downloads.');
}

el('start').addEventListener('click', () => void start().catch((e: Error) => { status(`It could not start: ${e.message}`); el<HTMLButtonElement>('start').disabled = false; }), { once: false });
