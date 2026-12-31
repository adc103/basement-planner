/**
 * A test on its own page (walls.html), apart from the app: aim at a wall and a dashed line shows where it is. Pull the
 * trigger (or pinch), look at each end or pull again to finish. It looks and feels like the app: same colors, wrist menu,
 * labels and ticks. It keeps a recording, so it can be worked on without the headset.
 */
import {
  DoubleSide, Group, Matrix4, Mesh, MeshBasicMaterial, PerspectiveCamera, PlaneGeometry, Quaternion, Raycaster, RingGeometry, Scene, SphereGeometry,
  Vector3, WebGLRenderer, type Object3D,
} from '@iwsdk/core';
import { strToU8, zipSync } from 'fflate';
import { FloorLeveller, type FloorSpaceState, type LevelFrame, type LevelSession, type LevelSpace } from '../app/floor-level.js';
import { formatLength } from '../core/units.js';
import { feedback } from '../input/feedback.js';
import { DimensionHUD } from '../ui/dimension-hud.js';
import { reducedMotion } from '../ui/motion-preference.js';
import { ROOM_COLOR } from '../ui/room-colors.js';
import { CeilingFinder, decode, floorFit, rayHitDepth, type DepthView, type RawDepth } from './depth-decode.js';
import { DepthDots } from './depth-dots.js';
import { Inspection, type Display } from './depth-inspection.js';
import { depthReport, takeDepth, type DepthBinding } from './depth-source.js';
import { confirmations, PlaneSurvey, WallCloud } from './plane-survey.js';
import { EndWatch } from './end-watch.js';
import { ease, GlideLine } from './glide.js';
import { DepthHistory, LineFit, fitWallAt } from './line-fit.js';
import { endAt, refineEnds, setEnd, SHORTEST, LineRoom, type LockedLine, type P2, type RoomWall } from './line-room.js';
import { Beam, Stroke } from './stroke.js';
import { WallOrigin } from './wall-origin.js';
import { WristDock, type DockButton } from './wrist-dock.js';

const el = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const status = (t: string) => { el('status').textContent = t; };
const feet = (m: number) => formatLength(m / 0.0254, 2);
const long = (w: RoomWall) => Math.hypot(w.b[0] - w.a[0], w.b[1] - w.a[1]);

/** Depth is looked at this often, and kept for the recording this often, ms. */
const EVERY_MS = 90, KEEP_MS = 200, MOST = 900;
/** Dashes as the app draws its guides. */
const DASH = 0.05, GAP = 0.03;
/** How far the dashes run on past an end still to be looked at. */
const LEAD = 0.9;

interface Taken extends RawDepth { editing?: boolean; blocked?: boolean; at: number; head: number[]; roomFromBase: number[]; tracking: WallOrigin['tracking'] }
const taken: Taken[] = [];
const events: Record<string, unknown>[] = [];
const room = new LineRoom();
const ceiling = new CeilingFinder();
const top = () => ceiling.height() ?? 2.4;

const MINT = ROOM_COLOR.aligned, YELLOW = ROOM_COLOR.held, BLUE = ROOM_COLOR.pick, GRAY = ROOM_COLOR.neutral;

/** Lines keep about the same width to the eye from across the room. */
const widen = (distance: number) => Math.min(2.6, Math.max(1, distance / 1.6));

/** A locked wall: a mint pane with its outline, opening up and down from the line it was locked on. */
class WallView {
  readonly line = new GlideLine();
  private readonly pane = new Mesh(new PlaneGeometry(1, 1), new MeshBasicMaterial({ color: MINT, transparent: true, opacity: 0.14, depthTest: false, depthWrite: false, side: DoubleSide }));
  private readonly sides = [0, 1, 2, 3].map(() => new Stroke(MINT, 3));
  /** The walls seen beside it and not locked yet: dashes round the corner, to say which come next. */
  readonly hints = [0, 1].map(() => new Stroke(GRAY, 4));
  next: [P2 | null, P2 | null] = [null, null];
  private age = 0;
  private readonly v = [0, 1, 2, 3].map(() => new Vector3());
  private readonly n = new Vector3();
  private readonly m = new Matrix4();
  private readonly x = new Vector3();
  private readonly y = new Vector3();
  constructor(private readonly scene: Group, w: RoomWall, private readonly from: number) {
    this.pane.renderOrder = 1; this.pane.matrixAutoUpdate = false; this.pane.frustumCulled = false;
    scene.add(this.pane, ...this.sides.map((s) => s.mesh), ...this.hints.map((s) => s.mesh));
    this.line.aim(w); this.next = w.next ?? [null, null];
  }
  update(dt: number, head: Vector3): void {
    this.age += dt;
    this.line.step(dt, 9);
    const { a, b, n } = this.line, k = reducedMotion() ? 1 : 1 - (1 - Math.min(1, this.age / 0.45)) ** 3;
    const low = this.from * (1 - k), high = this.from + (top() - this.from) * k;
    this.n.set(n[0], 0, n[1]);
    const [p, q, r, s] = this.v as [Vector3, Vector3, Vector3, Vector3];
    // These overlays have depth testing disabled. Keep every edge on the measured face.
    p.set(a[0], low, a[1]); q.set(b[0], low, b[1]);
    r.copy(q).setY(high); s.copy(p).setY(high);
    this.x.subVectors(q, p); this.y.set(0, high - low, 0);
    this.pane.matrix.copy(this.m.makeBasis(this.x, this.y, this.n).setPosition((p.x + q.x) / 2, (low + high) / 2, (p.z + q.z) / 2));
    this.pane.matrixWorldNeedsUpdate = true;
    // A brighter moment as it lands.
    this.pane.material.opacity = 0.14 + 0.26 * Math.max(0, 1 - this.age / 0.7);
    const half = 0.003 * widen(Math.abs((head.x - a[0]) * n[0] + (head.z - a[1]) * n[1]));
    this.sides[0]!.place(p, q, this.n, half); this.sides[1]!.place(s, r, this.n, half);
    this.sides[2]!.place(p, s, this.n, half); this.sides[3]!.place(q, r, this.n, half);
    for (const i of [0, 1] as const) {
      const to = this.next[i], end = i ? b : a, way = i ? -1 : 1;
      if (!to) { this.hints[i]!.hide(); continue; }
      p.set(end[0], this.from, end[1]); q.set(to[0], this.from, to[1]);
      this.x.set((b[0] - a[0]) * way, 0, (b[1] - a[1]) * way).normalize();
      this.hints[i]!.set('dash', DASH).set('gap', GAP).set('opacity', 0.8 * k).set('fadeB', 0.5).place(p, q, this.x, half * 1.1);
    }
  }
  dispose(): void {
    this.scene.remove(this.pane); this.pane.geometry.dispose(); this.pane.material.dispose();
    for (const s of [...this.sides, ...this.hints]) s.dispose();
  }
}

async function start(): Promise<void> {
  const engine = el<HTMLSelectElement>('engine').value;
  const planes = engine === 'planes';
  const size = Number(el<HTMLSelectElement>('resolution').value);
  const inspection = new Inspection(el<HTMLSelectElement>('display').value as Display);
  Object.assign(depthReport, { engine, size, display: inspection.display });
  const cloud = new WallCloud();
  let survey: PlaneSurvey | null = null;
  let bytesKept = 0;
  let verified: [boolean,boolean] = [false,false];
  el<HTMLButtonElement>('start').disabled = true;
  const xr = navigator.xr;
  if (!xr || !(await xr.isSessionSupported('immersive-ar').catch(() => false))) return status('Open this page in the browser on your Quest.');
  const canvas = document.createElement('canvas');
  const g = canvas.getContext('webgl2', { xrCompatible: true, alpha: true, antialias: true }) as WebGL2RenderingContext;
  const renderer = new WebGLRenderer({ canvas, context: g, alpha: true, antialias: true });
  renderer.setClearAlpha(0);
  renderer.xr.enabled = true;
  const requested = el<HTMLSelectElement>('space').value;
  el<HTMLSelectElement>('space').disabled = true;
  const optionalFeatures = ['anchors', 'depth-sensing', 'hand-tracking', 'layers'];
  if (requested === 'unbounded') optionalFeatures.push('unbounded');
  const session = await xr.requestSession('immersive-ar', {
    requiredFeatures: ['local-floor'],
    optionalFeatures,
    depthSensing: { usagePreference: ['gpu-optimized', 'cpu-optimized'], dataFormatPreference: ['float32', 'unsigned-short', 'luminance-alpha'] },
  } as unknown as XRSessionInit);
  const features = (session as unknown as { enabledFeatures?: string[] }).enabledFeatures;
  depthReport.space = features?.includes('unbounded') ? 'unbounded' : 'local-floor';
  Object.assign(depthReport, { requested, active: depthReport.space });
  renderer.xr.setReferenceSpaceType(depthReport.space as XRReferenceSpaceType);
  // That space starts at the head, not the floor: the app's leveller shifts it so y = 0 is the floor.
  const level: FloorSpaceState = { session: null, ready: false, resets: 0, localFloor: null };
  const leveller = new FloorLeveller({
    getReferenceSpace: () => renderer.xr.getReferenceSpace() as unknown as LevelSpace | null,
    setReferenceSpace: (space) => renderer.xr.setReferenceSpace(space as unknown as XRReferenceSpace),
    offset: (base, t) => { const k = t as unknown as XRRigidTransform; return (base as unknown as XRReferenceSpace).getOffsetReferenceSpace(new XRRigidTransform(k.position, k.orientation)) as unknown as LevelSpace; },
    status: (text) => { depthReport.space = text; },
    log: (message) => console.info(message),
  }, level);

  feedback.unlock();
  const began = performance.now(), since = () => Math.round(performance.now() - began);
  feedback.attach(session);
  session.addEventListener('selectstart', feedback.unlock);
  const scene = new Scene(), camera = new PerspectiveCamera();
  // Inverting the anchor pose on the tracking rig is equivalent to parenting
  // the room to the anchor. This keeps the solver and every visual in room units.
  const rig = new Group(), eye = new Group(), capture = new Matrix4(), sensor = new Matrix4();
  rig.matrixAutoUpdate = false;
  rig.add(camera, eye);
  const wallLayer = new Group();
  scene.add(rig, wallLayer);
  let dots: DepthDots | null = inspection.display === 'walls' ? null : new DepthDots(scene,size);
  let latestAt = -Infinity;
  let lastCapture: Taken | null = null;
  const retain = (f: Taken) => {
    if (taken.at(-1)?.at === f.at) return;
    if (taken.length >= MOST || bytesKept + f.rgba.length > 96 * 1024 * 1024) {
      depthReport.truncated = true;
      return;
    }
    bytesKept += f.rgba.length;
    taken.push(f);
  };
  const beam = new Beam(24), dock = new WristDock(28), hud = new DimensionHUD(14), chip = new DimensionHUD(1);
  // The wall you aim at; the part of it seen so far; what is left to look at either way; and the corners reached.
  const guide = new Stroke(GRAY, 20).set('dash', DASH).set('gap', GAP), solid = new Stroke(YELLOW, 22);
  const leads = [0, 1].map(() => new Stroke(GRAY, 20).set('dash', DASH).set('gap', GAP));
  const posts = [0, 1].map(() => new Stroke(MINT, 21).set('dash', DASH).set('gap', GAP));
  const dot = new Mesh(new SphereGeometry(0.012, 20, 14), new MeshBasicMaterial({ color: BLUE, depthTest: false, transparent: true, toneMapped: false }));
  const ring = new Mesh(new RingGeometry(0.03, 0.036, 48), new MeshBasicMaterial({ color: BLUE, depthTest: false, transparent: true, toneMapped: false, side: DoubleSide }));
  dot.renderOrder = 32; ring.renderOrder = 31;
  for (const x of [dot, ring]) { x.visible = false; x.frustumCulled = false; }
  wallLayer.add(guide.mesh, solid.mesh, ...leads.map((x) => x.mesh), ...posts.map((x) => x.mesh), ring);
  scene.add(beam.mesh, dot, dock.mesh, hud.root, chip.root);
  type Side = 'left' | 'right';
  const sides: Side[] = ['left', 'right'];
  const hands = [0, 1].map((i) => {
    const c = renderer.xr.getController(i), grip = renderer.xr.getControllerGrip(i);
    c.visible = grip.visible = false;
    c.addEventListener('connected' as never, (e: { data: XRInputSource }) => { if (e.data.handedness !== 'none') sides[i] = e.data.handedness; });
    rig.add(c, grip);
    return c;
  });
  const sideOf = (hand: Object3D): Side => sides[hands.indexOf(hand as never)]!;

  /** The newest depth picture, and the line being looked along. */
  let newest: DepthView | null = null, going: LineFit | null = null;
  /** What is drawn: the wall aimed at, and the line under way. */
  const aim = new GlideLine(), run = new GlideLine();
  const walls: WallView[] = [];
  let ended = false, trouble = '', aiming: Object3D | null = null, hint = '', hintUntil = 0, pulled = -1e9;
  let over: DockButton | null = null, pressedButton: DockButton | null = null;
  /** Where the hand points now. */
  const spot = { on: 'none' as 'none' | 'dock' | 'wall' | 'thing', t: 2, p: new Vector3() };
  let watch = new EndWatch(), runNext: [P2 | null, P2 | null] = [null, null];
  const history = new DepthHistory();
  let resets = level.resets, origin: WallOrigin | null = null;
  let restoring = false, resetAt = 0, aligned = false, lostAt = 0;
  let editing = false, startedAt = 0;
  let draft: LockedLine | null = null, evidence: [boolean, boolean] = [false, false];
  let joined: [boolean,boolean] = [false,false];
  const progress = [0, 0];
  const preview = (fit: LineFit, at: number, pose?: number[]) => {
    const seed = refineEnds(fit.line(), draft);
    if (fit.span() < SHORTEST) {
      draft = null;
      verified = evidence = joined = [false,false];
      return seed;
    }
    const raw = room.complete(pose && survey ? survey.solve(seed, cloud, at) : seed);
    draft = raw;
    const l = room.preview(raw);
    runNext = l.next ?? [null, null];
    joined = raw.surveyed ? l.corners : [false,false];
    evidence = fit.corners();
    verified = confirmations(raw,l,fit.confirmed(),survey);
    if (pose && !editing && watch.observe([l.a, l.b], verified, at, pose, joined) && (evidence[0] || evidence[1] || joined[0] || joined[1])) feedback.emit('snap', aiming ? sideOf(aiming) : 'right');
    return l;
  };
  const pointedEnd = () => draft && spot.on === 'thing' ? endAt(draft, spot.p.x, spot.p.z) : null;
  const hasReason = (reason: string) => survey?.ends[0].reason === reason || survey?.ends[1].reason === reason;
  const say = (text: string, ms = 2200) => { hint = text; hintUntil = performance.now() + ms; };

  const ray = new Raycaster(), o = new Vector3(), d = new Vector3(), q = new Quaternion();
  const cast = (hand: Object3D) => { hand.getWorldPosition(o); d.set(0, 0, -1).applyQuaternion(hand.getWorldQuaternion(q)); ray.set(o, d); };
  const oa = [0, 0, 0], da = [0, 0, 0];

  let aimAlpha = 0, lockedHeight = 1.8;
  const label2 = new Vector3();
  const dashes = (s: Stroke, a: Vector3, b: Vector3, k: number) => {
    // Dashes stay put on the wall while the ends move.
    const l = Math.hypot(b.x - a.x, b.z - a.z) || 1, along = (a.x * (b.x - a.x) + a.z * (b.z - a.z)) / l, every = (DASH + GAP) * k;
    return s.set('dash', DASH * k).set('gap', GAP * k).set('shift', ((-along % every) + every) % every);
  };
  let triedAt = -Infinity, target: LockedLine | null = null;
  /** The pointer always uses depth. The guide is a separate, slower fit. */
  const point = (now: number, select = false) => {
    spot.on = 'none'; over = null;
    if (!aiming) return;
    cast(aiming); o.toArray(oa); d.toArray(da);
    const menu = dock.hit(ray);
    over = menu?.id ?? null;
    if (menu) { spot.on = 'dock'; spot.t = menu.t; return void spot.p.copy(o).addScaledVector(d, menu.t); }
    if (inspection.display === 'raw') return;
    const view = aligned && since() - latestAt < 450 ? newest : null;
    const depth = view && rayHitDepth(view, oa, da);
    if (!view || depth === null) {
      target = null; aim.clear();
      return;
    }
    spot.t = depth;
    spot.p.copy(o).addScaledVector(d, depth);
    spot.on = 'thing';
    if (going) return;
    // On trigger, estimate from precisely the same frame and point as
    // the pointer, independent of the visually smoothed guide.
    if (select || now - triedAt >= EVERY_MS) {
      triedAt = now;
      target = fitWallAt(view, spot.p.toArray(), oa, top(), planes);
      if (target) {
        lockedHeight = spot.p.y;
        if (aim.aim(target)) aimAlpha = 0;
      } else aim.clear();
    }
    if (target && aim.shown) spot.on = 'wall';
  };

  const refresh = (fresh = false) => {
    // Each wall keeps its own picture, so ends glide to their new corners.
    const now = room.walls(), old = [...walls];
    walls.length = 0;
    for (const [i, w] of now.entries()) {
      const mine = fresh && i === now.length - 1 ? -1 : old.findIndex((v) => {
        const mx = (w.a[0] + w.b[0] - v.line.a[0] - v.line.b[0]) / 2, mz = (w.a[1] + w.b[1] - v.line.a[1] - v.line.b[1]) / 2;
        return w.n[0] * v.line.n[0] + w.n[1] * v.line.n[1] > 0.9 && Math.abs(mx * w.n[0] + mz * w.n[1]) < 0.35 && Math.hypot(mx, mz) < 1.5;
      });
      if (mine >= 0) { const v = old.splice(mine, 1)[0]!; v.line.aim(w); v.next = w.next ?? [null, null]; walls.push(v); }
      else walls.push(new WallView(wallLayer, w, lockedAt));
    }
    for (const v of old) v.dispose();
  };
  let lockedAt = 1.2;
  const lock = (by: 'corners' | 'trigger') => {
    if (!going || !draft) return;
    const l = draft;
    room.add(l);
    events.push({ at: since(), lock: { by, ...l, evidence: survey?.ends.map(q => ({ ...q })), h: going.h, span: going.span(), corners: going.corners(), pictures: going.pictures, held: [...watch.held] } });
    lockedAt = going.h; going = null; draft = null; run.clear(); aim.clear(); target = null; aimAlpha = 0;
    refresh(true);
    feedback.emit('commit', aiming ? sideOf(aiming) : 'right');
    const all = room.walls();
    if (all.length > 2 && all.every((w) => w.corners[0] && w.corners[1])) say('All corners joined. Raise your left wrist for Done.', 5000);
    else say('Wall locked. Raise wrist for Done.');
  };

  const inspectedWall = () => going ? (run.shown ? run : null) : walls.at(-1)?.line ?? (aim.shown ? aim : null);
  const inspect = (at: number, button: Display | 'snapshot') => {
    if (button === 'snapshot') {
      if (!inspection.advance(at - latestAt < 450 ? newest : null)) return say('Hold still for a live depth frame');
      if (inspection.mode === 'frozen' && lastCapture) retain(lastCapture);
    } else {
      inspection.display = button;
      if (button === 'walls') inspection.clear();
      else dots ??= new DepthDots(scene,size);
      if (button === 'raw') { aim.clear(); editing = false; }
    }
    dots?.refresh(inspection,newest,inspectedWall());
    events.push({ at, display: inspection.display, mode: inspection.mode, frameAt: latestAt });
    say(inspection.display === 'walls' ? 'Walls' : inspection.mode === 'frozen' ? 'Frozen in yellow. Compare for live dots'
      : inspection.mode === 'compare' ? 'Green within 2 cm. Red over 5 cm' : inspection.display === 'raw' ? 'Raw depth. Pull to freeze' : 'Depth and walls');
  };

  let pressing = false;
  for (const hand of hands) {
    hand.addEventListener('selectstart' as never, () => { pressing = true; if (hand === aiming) pressedButton = over; pulled = performance.now(); });
    hand.addEventListener('selectend' as never, () => { pressing = false; pressedButton = null; });
    hand.addEventListener('select' as never, () => {
      if (!aligned || level.resets !== resets) return;
      const at = since(), side = sideOf(hand);
      if (aiming !== hand) { aiming = hand; spot.on = 'none'; }
      point(performance.now(), true);
      if (spot.on === 'dock') {
        if (over === 'snapshot' || over === 'raw' || over === 'both' || over === 'walls') {
          feedback.emit('tap', side);
          return inspect(at,over);
        }
        if (over === 'done') {
          feedback.emit('tap', side);
          if (!going) return void session.end();
          if (inspection.display === 'raw') return inspect(at,'both');
          if (!draft) return say('Look along the wall a little more');
          editing = !editing;
          hint = '';
          return;
        }
        if (over !== 'undo' || !(going || room.count)) return;
        events.push({ at, undo: going ? 'line' : 'wall' });
        feedback.emit('delete', side);
        if (going) { going = null; draft = null; run.clear(); say('Line dropped'); } else { room.undo(); refresh(); say('Wall removed'); }
        return;
      }
      if (inspection.display === 'raw') return inspect(at,'snapshot');
      if (going) {
        if (draft && !editing) return lock('trigger');
        if (draft && spot.on === 'thing') {
          const i = pointedEnd();
          if (i === null) return say('Aim closer to the end you want to set');
          const adjusted = setEnd(draft, i, spot.p.x, spot.p.z);
          if (Math.hypot(adjusted.a[0] - adjusted.b[0], adjusted.a[1] - adjusted.b[1]) < SHORTEST) return say('Wall too short');
          draft = adjusted;
          events.push({ at, pin: { i, p: i ? adjusted.b : adjusted.a } });
          editing = false;
          const shown = room.preview(draft);
          joined = draft.surveyed ? shown.corners : [false,false];
          run.aim(shown);
          feedback.emit('snap', side);
          return say('End set. Pull again to finish.');
        }
        if (draft) return say('Aim at an end or choose Cancel.');
        feedback.emit('error', side);
        return say('Look along the wall a little more');
      }
      if (spot.on !== 'wall' || !target) {
        events.push({ at, start: { o: [...oa], d: [...da], h: null } });
        feedback.emit('error', side);
        return say(spot.on === 'none' ? 'No live depth. Look at the wall.' : 'No flat wall there. Aim at a bare part.');
      }
      // Seed the fit at the exact measured depth hit and fresh normal.
      if (!newest || flip === null) return;
      if (lastCapture) retain(lastCapture);
      going = new LineFit([spot.p.x, spot.p.y, spot.p.z], target.n, top(), true, planes ? [] : history.recent(newest, at), planes);
      survey = planes ? new PlaneSurvey(going.read) : null;
      editing = false; startedAt = at; watch = new EndWatch(); progress.fill(0);
      draft = null; evidence = joined = [false, false]; runNext = [null, null];
      going.add(newest);
      run.openFrom([spot.p.x, spot.p.z], going.span() > 0 ? preview(going, at) : { a: [spot.p.x, spot.p.z], b: [spot.p.x, spot.p.z], n: target.n });
      hint = '';
      events.push({ at, frameAt: latestAt, start: { o: [...oa], d: [...da], h: going.h, n: [...target.n], p: spot.p.toArray(), roof: top() } });
      feedback.emit('tap', side);
    });
  }

  /** Which way up the headset sends its pictures: settled by the first few, by which way puts the floor underfoot. */
  let flip: boolean | null = null, up = 0, down = 0, votes = 0;
  const arrived = (f: RawDepth, at: number, pose: number[]) => {
    if (flip === null) {
      up += floorFit(decode(f, false)); down += floorFit(decode(f, true));
      if (++votes >= 4 && (Math.abs(up - down) >= 0.4 || votes >= 20)) { flip = down > up; depthReport.flip = flip; }
    }
    newest = decode(f, flip ?? true);
    if (flip === null) return;
    latestAt = at;
    if (inspection.display === 'raw') return;
    if (votes++ < 60 || votes % 8 === 0) ceiling.add(newest);
    if (engine === 'strip') history.remember(newest, at);
    if (!going || at <= startedAt) return;
    if (survey) cloud.fill(newest, ...going.strip);
    const before = going.pictures;
    going.add(newest);
    if ((!survey && going.pictures === before) || !going.span()) return;
    run.aim(preview(going, at, pose));
    const blocked = !aligned || editing || pressing || spot.on === 'dock';
    if (lastCapture) { lastCapture.editing = editing; lastCapture.blocked = blocked; }
    if (!blocked && watch.both && draft && !draft.fixed) lock('corners');
  };

  const was = new Quaternion(), wasAt = new Vector3(), is = new Quaternion(), isAt = new Vector3();
  const head = new Vector3(), forward = new Vector3(), wrist = new Vector3(), n3 = new Vector3(), a3 = new Vector3(), b3 = new Vector3(), c3 = new Vector3(), label = new Vector3();
  let before = 0, last = -1e9, kept = -1e9, none = 0, hurried = -1e9, busy = false, spotAlpha = 0, flat = 0, labelled = false;
  const mid = (w: GlideLine, out: Vector3) => out.set((w.a[0] + w.b[0]) / 2 + w.n[0] * 0.04, 1.45, (w.a[1] + w.b[1]) / 2 + w.n[1] * 0.04);

  renderer.setAnimationLoop((now, frame) => {
    if (!frame || ended) return;
    const dt = Math.min(0.1, Math.max(0.001, (now - before) / 1000));
    before = now;
    leveller.update(session as unknown as LevelSession, frame as unknown as LevelFrame);
    if (resets !== level.resets) {
      resets = level.resets;
      inspection.clear(); latestAt = -Infinity; lastCapture = null;
      dots?.refresh(inspection,null,null);
      history.clear(); newest = null; aim.clear(); run.clear(); going = null; draft = null;
      aligned = false; lostAt = 0; resetAt = now; restoring = room.count > 0;
      spot.on = 'none'; over = null; pressedButton = null; pressing = false;
      events.push({ at: since(), reset: resets });
      if (!restoring) { origin?.dispose(); origin = null; }
      say('Tracking reset. Aim again.');
    }
    // Never overlay stale coordinates or mix them into the next measurement.
    if ((restoring && now - resetAt > 10000) || (lostAt && now - lostAt > 10000)) {
      trouble = 'Tracking could not be restored. Your locked walls are available below.';
      renderer.setAnimationLoop(null);
      void session.end();
      return;
    }
    if (!level.ready) return;
    const base = renderer.xr.getReferenceSpace()!;
    if (!origin) {
      origin = new WallOrigin();
      origin.start(frame, (level.localFloor as unknown as XRReferenceSpace | null) ?? base);
    }
    if (!origin.update(frame, base, restoring)) return;
    if (restoring) {
      restoring = false;
      events.push({ at: since(), restored: resets, roomFromBase: origin.roomFromBase.toArray() });
      say('Walls realigned. Aim again.');
      // The renderer already sampled the cameras in the previous base this frame.
      return;
    }
    const viewer = frame.getViewerPose(base), view = viewer?.views[0];
    lostAt = origin.tracking === 'lost' ? lostAt || now : 0;
    aligned = !!viewer && !lostAt;
    if (!viewer || !view) return;
    rig.matrix.copy(origin.roomFromBase);
    eye.matrix.fromArray(viewer.transform.matrix).decompose(eye.position, eye.quaternion, eye.scale);
    rig.updateMatrixWorld(true);
    if (aligned) {
      // Turning fast, the picture and the head's place no longer go together.
      is.setFromRotationMatrix(eye.matrixWorld); isAt.setFromMatrixPosition(eye.matrixWorld);
      const steady = is.angleTo(was) / dt < 1.3 && isAt.distanceTo(wasAt) / dt < 1.3;
      was.copy(is); wasAt.copy(isAt);
      if (!steady) hurried = now;
      if (steady && !busy && now - last > EVERY_MS) {
        last = now;
        const job = takeDepth(g, session, frame, view, (renderer.xr as unknown as { getBinding(): DepthBinding | null }).getBinding(), size);
        const epoch = resets, at = since(), tracking = origin.tracking, pose = eye.matrixWorld.toArray(), keep = now - kept > KEEP_MS || going !== null;
        if (!job) none++;
        else {
          // One readback at a time. Save the capture transform before the next
          // frame updates the anchor, including when the GPU responds late.
          capture.copy(rig.matrix);
          busy = true;
          if (keep) kept = now;
          job.then((f) => {
            if (ended || epoch !== level.resets) return;
            sensor.fromArray(f.pose).premultiply(capture).toArray(f.pose);
            lastCapture = { ...f, at, head: pose, tracking, roomFromBase: capture.toArray() };
            if (keep) retain(lastCapture);
            arrived(f, at, pose);
            if (flip !== null) dots?.refresh(inspection,newest,inspectedWall());
          })
            .catch((e: Error) => { trouble = e.message; }).finally(() => { busy = false; });
        }
      }
    }
    head.setFromMatrixPosition(eye.matrixWorld);
    forward.set(0, 0, -1).applyQuaternion(eye.getWorldQuaternion(q));

    // The hand that last pulled does the aiming; to begin with the right one.
    if (!aiming?.visible) aiming = hands.find((h) => h.visible && sideOf(h) === 'right') ?? hands.find((h) => h.visible) ?? null;
    const left = hands.findIndex((h, i) => h.visible && sides[i] === 'left' && h !== aiming);
    if (left >= 0) {
      const grip = renderer.xr.getControllerGrip(left);
      wrist.setFromMatrixPosition((grip.visible ? grip : hands[left]!).matrixWorld);
    }
    dock.place(left >= 0 ? wrist : null, head, forward, dt, pressedButton !== null || (spot.on === 'dock' && now - pulled < 200));
    const raw = inspection.display === 'raw', fresh = since() - latestAt < 450;
    wallLayer.visible = !raw;
    dots?.show(inspection,aligned,fresh);
    aim.step(dt); run.step(dt, 11);
    point(now);
    feedback.edge('hover', over, aiming ? sideOf(aiming) : 'right');

    // The beam and where it lands.
    const onWall = spot.on === 'wall', lands = spot.on !== 'none', far = widen(spot.t);
    spotAlpha += ((lands ? 1 : 0) - spotAlpha) * ease(dt, 20);
    flat += ((onWall ? 1 : 0) - flat) * ease(dt, 16);
    beam.mesh.visible = false;
    if (aiming && (!raw || spot.on === 'dock')) {
      beam.mesh.position.copy(o); beam.mesh.quaternion.setFromRotationMatrix(aiming.matrixWorld);
      // Under the labels out in the room, over the menu it points at.
      beam.mesh.renderOrder = spot.on === 'dock' ? 29 : 24;
      beam.show(Math.max(0.2, lands ? spot.t - 0.01 : 1.2), lands ? 0.95 : 0.45, now - pulled < 160 ? ROOM_COLOR.selected : 0xffffff);
    }
    const punch = Math.max(0, 1 - (now - pulled) / 220);
    dot.visible = lands && aiming !== null;
    dot.position.copy(spot.p); dot.scale.setScalar((spot.on === 'dock' ? 0.45 : far * 0.8) * (1 - 0.25 * punch));
    dot.material.opacity = spotAlpha; dot.material.color.setHex(going && spot.on !== 'dock' ? YELLOW : BLUE);
    ring.visible = dot.visible && flat > 0.02 && onWall;
    if (ring.visible) {
      const w = going ? run : aim;
      ring.position.copy(spot.p);
      ring.rotation.set(0, Math.atan2(w.n[0], w.n[1]), 0);
      ring.scale.setScalar(far * (0.7 + 0.3 * flat) * (1 + 0.7 * punch * punch));
      ring.material.opacity = 0.9 * flat * (1 - 0.5 * punch); ring.material.color.copy(dot.material.color);
    }

    // Aiming: dashes across the whole wall, at the very height of the hand.
    aimAlpha += ((!going && onWall ? 1 : 0) - aimAlpha) * ease(dt, 14);
    if (!raw && !going && aim.shown && onWall) {
      n3.set(aim.n[0], 0, aim.n[1]);
      a3.set(aim.a[0], lockedHeight, aim.a[1]); b3.set(aim.b[0], lockedHeight, aim.b[1]);
      dashes(guide, a3, b3, far).set('opacity', aimAlpha).set('fadeA', 0.35).set('fadeB', 0.35).place(a3, b3, n3, 0.0035 * far);
    } else guide.hide();

    // In Set end mode, show the exact projection the trigger will commit.
    // Reuse the existing post so the old endpoint cannot look selected.
    const setting = editing ? pointedEnd() : null;
    let settingLength = 0;
    // Under way: solid where it has been seen, dashes on toward the ends still to look at, a post at each corner reached.
    if (!raw && going && run.shown) {
      const h = going.h, wide = widen(head.distanceTo(c3.set((run.a[0] + run.b[0]) / 2, h, (run.a[1] + run.b[1]) / 2)));
      n3.set(run.n[0], 0, run.n[1]);
      a3.set(run.a[0], h, run.a[1]); b3.set(run.b[0], h, run.b[1]);
      if (draft && setting !== null) {
        const end = setting ? b3 : a3, other = setting ? draft.a : draft.b;
        const [nx, nz] = draft.n;
        const dx = spot.p.x - other[0], dz = spot.p.z - other[1];
        const along = dz * nx - dx * nz;
        end.set(other[0] - nz * along, h, other[1] + nx * along);
        settingLength = Math.abs(along);
      }
      solid.place(a3, b3, n3, 0.0055 * wide);
      const l = run.length || 1, march = reducedMotion() ? 0 : (now / 1000 * 0.16) % ((DASH + GAP) * wide);
      for (let i = 0; i < 2; i++) {
        const end = i ? b3 : a3;
        if (setting === i) {
          leads[i].hide();
          posts[i].color(settingLength < SHORTEST ? ROOM_COLOR.warn : BLUE);
          posts[i].set('dash', 0).set('fadeA', 0).set('fadeB', 0)
            .place(label.copy(end).setY(0), c3.copy(end).setY(top()), n3, .003 * wide);
          continue;
        }
        const way = i ? 1 : -1;
        // A short mark grows into a full post as repeated measurements agree.
        if (joined[i]) {
          leads[i].hide();
          posts[i].color(MINT);
          posts[i].set('dash',0).set('fadeA',0).set('fadeB',0)
            .place(label.copy(end).setY(0),c3.copy(end).setY(top()),n3,.004*wide);
          progress[i] = 1;
          continue;
        }
        const pending = survey && !verified[i] && !draft?.fixed?.[i];
        posts[i].color(pending ? ROOM_COLOR.warn : MINT);
        const target = draft?.fixed?.[i] ? 1 : Math.max(evidence[i] ? 0.1 : 0, Math.min(pending ? .46 : 1, watch.held[i]!));
        const held = progress[i] = reducedMotion() ? target : progress[i]! + (target - progress[i]!) * ease(dt, 18);
        if (draft?.fixed?.[i] || evidence[i]) {
          // Turn the dashes as soon as the corner is measured. Never point through it.
          const to = draft?.fixed?.[i] ? null : runNext[i];
          if (to) {
            label.set((a3.x - b3.x) * way, 0, (a3.z - b3.z) * way).normalize(); c3.set(to[0], h, to[1]);
            leads[i]!.set('dash', DASH * wide).set('gap', GAP * wide).set('shift', target < 1 ? march : 0).set('fadeB', 0.5).set('opacity', 0.4 + 0.6 * held).place(end, c3, label, 0.0035 * wide);
          } else leads[i]!.hide();
          if (held < 0.01) { posts[i]!.hide(); continue; }
          const w = wide;
          label.copy(end).setY(h * (1 - held)); c3.copy(end).setY(h + (top() - h) * held);
          posts[i]!.set('dash', DASH * w).set('gap', GAP * w).set('fadeA', 0.3).set('fadeB', 0.1).place(label, c3, n3, 0.004 * w);
        } else {
          posts[i]!.hide();
          c3.set(end.x + (b3.x - a3.x) / l * LEAD * way, h, end.z + (b3.z - a3.z) / l * LEAD * way);
          leads[i]!.set('dash', DASH * wide).set('gap', GAP * wide).set('shift', march).set('fadeB', LEAD).set('opacity', 1).place(end, c3, n3, 0.0035 * wide);
        }
      }
    } else for (const x of [solid, ...leads, ...posts]) x.hide();
    for (const w of walls) w.update(dt, head);

    // Labels: at most one message, where you are looking or pointing; and each wall's length.
    if (now > hintUntil) hint = '';
    const slow = now - hurried < 500 && now - last > 600;
    const tell = !aligned ? 'Waiting for room tracking' : trouble ? `Trouble: ${trouble}` : !taken.length ? (none > 12 ? 'This headset gives no depth here' : 'Look around for a moment')
      : slow ? 'Turn a little slower' : hint ? hint
      : raw ? (dock.isOpen ? '' : inspection.mode === 'live' ? 'Pull to freeze depth' : inspection.mode === 'frozen' ? 'Pull to compare' : 'Pull to clear comparison')
      : going && editing ? (setting === null ? 'Aim at an end or cancel on wrist' : settingLength < SHORTEST ? 'Wall too short' : 'Line up the blue post and pull')
      : going && draft?.fixed ? 'Pull to finish or set another end on wrist'
      : going && draft && hasReason('Corner mismatch') ? 'Corners disagree. Step sideways and rescan the amber end'
      : going && draft && survey && watch.held.includes(1) && (!verified[0] || !verified[1])
        ? (hasReason('Views disagree') || hasReason('Step sideways')
          ? 'Shift sideways to check amber ends' : 'Look past the remaining end or pull to finish')
      : going && draft && joined[0] && joined[1] ? 'Both corners joined'
      : going && draft && (joined[0] || joined[1]) ? 'Look toward the remaining end or pull to finish'
      : going && draft && watch.held.includes(1) ? 'Look toward dashes or pull to finish'
      : going && draft ? 'Look at both ends or pull to finish'
      : going ? 'Look along the wall'
      : !room.count ? (onWall ? 'Pull the trigger to start this wall' : spot.on === 'thing' ? 'Aim at a bare part of a wall, up high' : 'Aim at a wall, up high') : '';
    let slots = 0;
    if (!raw && going && run.shown) {
      // The length rides along the line under your eyes.
      const on = run.hit(head.toArray(oa), forward.toArray(da)), l = run.length || 1, ux = (run.b[0] - run.a[0]) / l, uz = (run.b[1] - run.a[1]) / l;
      const t = on ? (head.x + forward.x * on.t - run.a[0]) * ux + (head.z + forward.z * on.t - run.a[1]) * uz : l / 2, k = Math.min(Math.max(t, 0.25), Math.max(l - 0.25, 0.25));
      c3.set(run.a[0] + ux * k + run.n[0] * 0.05, going.h - 0.13, run.a[1] + uz * k + run.n[1] * 0.05);
      if (labelled) label2.lerp(c3, ease(dt, 10)); else label2.copy(c3);
      labelled = true;
      hud.show(slots++, feet(setting === null ? run.length : settingLength), label2, 0.085);
      hud.show(slots++, tell, c3.copy(label2).setY(label2.y - 0.115 * widen(label2.distanceTo(head)) ** 0.7), 0.065);
    } else {
      labelled = false;
      if (tell && spot.on !== 'dock') {
        if (lands) c3.copy(spot.p).addScaledVector(d, -0.06).setY(spot.p.y - 0.1 * far); else c3.copy(head).addScaledVector(forward, 1.4).setY(head.y + forward.y * 1.4 - 0.15);
        hud.show(slots++, tell, c3, 0.065);
      }
    }
    if (!raw) for (const w of walls) if (slots < hud.capacity) hud.show(slots++, feet(w.line.length), mid(w.line, c3), 0.075);
    hud.clearFrom(slots);
    hud.updateScale(eye, dt);
    // Under the left hand while the menu is down, as in the app.
    if (left >= 0 && !dock.isOpen && level.ready) chip.show(0, going ? 'Raise wrist to drop the line' : room.count ? 'Raise wrist for Undo and Done' : 'Raise wrist for the menu', c3.copy(wrist).setY(wrist.y - 0.07), 0.022);
    else chip.clearFrom(0);
    chip.updateScale(eye, dt);

    const count = room.count;
    dock.draw({
      title: raw ? 'Raw depth' : inspection.display === 'both' ? 'Depth + walls' : 'Walls', count: count ? `${count} locked` : '', over, pressed: pressedButton, undo: going ? 'Drop line' : 'Undo', canUndo: going !== null || count > 0,
      action: going ? (raw ? 'Resume' : editing ? 'Cancel' : 'Set end') : 'Done',
      status: inspection.display !== 'walls' && inspection.mode === 'compare' ? 'Green to 2 cm / orange to 5 cm / red above'
        : raw ? (going ? 'Wall paused. Choose Both to resume' : 'Trigger outside menu to ' + inspection.action.toLowerCase())
        : going ? (editing ? 'Aim at an end and pull' : 'Pull again to finish the wall') : count ? 'Aim at the next wall, or finish' : 'Aim at a wall and pull the trigger',
    }, inspection,dots,fresh ? newest : null,inspectedWall(),now);
    renderer.render(scene, camera);
  });
  session.addEventListener('end', () => {
    ended = true;
    renderer.setAnimationLoop(null);
    Object.assign(depthReport, { trouble, none, upVotes: up, downVotes: down, ua: navigator.userAgent, features });
    origin?.dispose();
    inspection.clear(); lastCapture = newest = null;
    dots?.dispose();
    dock.dispose();
    hud.dispose(); chip.dispose(); beam.mesh.material.dispose();
    session.removeEventListener('selectstart', feedback.unlock);
    for (const w of walls) w.dispose();
    for (const stroke of [guide,solid,...leads,...posts]) stroke.dispose();
    for (const marker of [dot,ring]) { marker.geometry.dispose(); marker.material.dispose(); }
    leveller.update(null, null);
    feedback.dispose();
    renderer.dispose();
    finish();
    if (trouble) status(trouble);
  });
  await renderer.xr.setSession(session);
  status('');
}

function finish(): void {
  el('result').hidden = false;
  el<HTMLButtonElement>('start').disabled = false;
  el('start').textContent = 'Start again';
  el('start').onclick = () => location.reload();
  const walls = room.walls(), all = walls.flatMap((w) => [w.a, w.b]);
  if (!walls.length) el('map').innerHTML = '<p>No walls were locked.</p>';
  else {
    const xs = all.map((p) => p[0]), zs = all.map((p) => p[1]), x0 = Math.min(...xs) - 0.6, z0 = Math.min(...zs) - 0.6;
    el('map').innerHTML = `<svg viewBox="${x0} ${z0} ${Math.max(...xs) + 0.6 - x0} ${Math.max(...zs) + 0.6 - z0}" role="img" aria-label="Your walls, from above">${walls.map((w) =>
      `<line x1="${w.a[0]}" y1="${w.a[1]}" x2="${w.b[0]}" y2="${w.b[1]}" stroke="#245c46" stroke-width=".07" stroke-linecap="round"/><text x="${(w.a[0] + w.b[0]) / 2 + w.n[0] * 0.48}" y="${(w.a[1] + w.b[1]) / 2 + w.n[1] * 0.3}" font-size=".2" text-anchor="middle" dominant-baseline="middle" fill="#19382d">${feet(long(w))}</text>`).join('')}</svg>`;
  }
  const h = ceiling.height();
  el('summary').textContent = `${depthReport.active} · ${taken.filter(p => p.tracking === 'tracked').length}/${taken.length} frames anchored${depthReport.truncated ? " (recording limit reached)" : ""} · ${walls.length} wall${walls.length === 1 ? '' : 's'}${h ? `, ceiling ${feet(h)}` : ''}.`;
  el('download').onclick = save;
}

function save(): void {
  const one = taken[0], bytes = new Uint8Array(taken.reduce((n, f) => n + f.rgba.length, 0));
  let at = 0;
  const pictures = taken.map(({ rgba, ...rest }) => { bytes.set(rgba, at); const start = at; at += rgba.length; return { ...rest, far: String(rest.far), start }; });
  const meta = { made: new Date().toISOString(), report: depthReport, size: one && [one.width, one.height], notes: el<HTMLTextAreaElement>('notes').value, ceiling: ceiling.height(), walls: room.walls(), events, pictures };
  const url = URL.createObjectURL(new Blob([zipSync({ 'walls.json': strToU8(JSON.stringify(meta)), 'depth.bin': bytes }, { level: 6 }) as Uint8Array<ArrayBuffer>], { type: 'application/zip' }));
  const a = document.createElement('a');
  a.href = url; a.download = `wall-test-${new Date().toISOString().slice(0, 16).replace(/[T:]/g, '-')}.zip`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  status('Saved to your downloads.');
}

el('replay').addEventListener('click', async () => {
  const { openReplay } = await import('./replay-page.js');
  openReplay();
});
el('start').addEventListener('click', () => void start().catch((e: Error) => { status(`It could not start: ${e.message}`); el<HTMLButtonElement>('start').disabled = false; }));
