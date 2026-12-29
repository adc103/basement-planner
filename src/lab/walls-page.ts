/**
 * A test on its own page (walls.html), apart from the app: aim at a wall and a level line shows where it is. Pull the
 * trigger (or pinch), look to both ends, and the wall locks. It keeps a recording, so it can be worked on without the
 * headset.
 */
import {
  BufferGeometry, CanvasTexture, DoubleSide, Float32BufferAttribute, Line, LineBasicMaterial, Mesh, MeshBasicMaterial, PerspectiveCamera,
  PlaneGeometry, Quaternion, Raycaster, Scene, SphereGeometry, SRGBColorSpace, Vector3, WebGLRenderer, type Object3D,
} from '@iwsdk/core';
import { strToU8, zipSync } from 'fflate';
import { FloorLeveller, type FloorSpaceState, type LevelFrame, type LevelSession, type LevelSpace } from '../app/floor-level.js';
import { CeilingFinder, decode, floorFit, rayHitDepth, wallAt, type DepthView, type RawDepth } from './depth-decode.js';
import { depthReport, takeDepth, type DepthBinding } from './depth-source.js';
import { LineFit } from './line-fit.js';
import { LineRoom, type RoomWall } from './line-room.js';

const el = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const status = (t: string) => { el('status').textContent = t; };
const feet = (m: number) => { const i = Math.round(m / 0.0254); return `${Math.floor(i / 12)}' ${i % 12}"`; };
const long = (w: RoomWall) => Math.hypot(w.b[0] - w.a[0], w.b[1] - w.a[1]);

const EVERY_MS = 200, MOST = 900;
/** A line shorter than this can't be locked. */
const SHORTEST = 0.6;
const WHITE = 0xffffff, YELLOW = 0xffe14a, GREEN = 0x46e2bc;

interface Taken extends RawDepth { at: number; head: number[] }
const taken: Taken[] = [];
const events: Record<string, unknown>[] = [];
const room = new LineRoom();
const ceiling = new CeilingFinder();
const top = () => ceiling.height() ?? 2.4;

/** Text on a dark card, painted again only when it changes. */
class Card {
  readonly mesh: Mesh<PlaneGeometry, MeshBasicMaterial>;
  private readonly canvas = document.createElement('canvas');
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
    c.textAlign = 'center'; c.textBaseline = 'middle';
    paint(c);
    this.texture.needsUpdate = true;
  }
}
const pill = (c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number, fill: string) => { c.beginPath(); c.roundRect(x, y, w, h, r); c.fillStyle = fill; c.fill(); };

/** Flat shapes in one color, seen from both sides and through things. */
class Shape {
  readonly mesh: Mesh<BufferGeometry, MeshBasicMaterial>;
  constructor(color: number, opacity: number, order: number) {
    this.mesh = new Mesh(new BufferGeometry(), new MeshBasicMaterial({ color, transparent: true, opacity, side: DoubleSide, depthTest: false, depthWrite: false, toneMapped: false }));
    this.mesh.renderOrder = order; this.mesh.frustumCulled = false; this.mesh.visible = false;
  }
  set(points: number[], color?: number): void {
    this.mesh.geometry.dispose();
    this.mesh.geometry = new BufferGeometry();
    this.mesh.geometry.setAttribute('position', new Float32BufferAttribute(points, 3));
    this.mesh.visible = points.length > 0;
    if (color !== undefined) this.mesh.material.color.setHex(color);
  }
}
/** An upright rectangle on a wall, from one spot along it to another, between two heights. */
function upright(out: number[], w: { a: [number, number]; b: [number, number]; n: [number, number] }, t0: number, t1: number, y0: number, y1: number): void {
  const l = Math.hypot(w.b[0] - w.a[0], w.b[1] - w.a[1]) || 1, ux = (w.b[0] - w.a[0]) / l, uz = (w.b[1] - w.a[1]) / l;
  const ox = w.a[0] + w.n[0] * 0.015, oz = w.a[1] + w.n[1] * 0.015;
  const ax = ox + ux * t0, az = oz + uz * t0, bx = ox + ux * t1, bz = oz + uz * t1;
  out.push(ax, y0, az, bx, y0, bz, bx, y1, bz, ax, y0, az, bx, y1, bz, ax, y1, az);
}

const BUTTONS = [{ id: 'undo', x: 40, w: 460, text: 'Undo' }, { id: 'done', x: 524, w: 460, text: 'Done' }] as const;

async function start(): Promise<void> {
  el<HTMLButtonElement>('start').disabled = true;
  const xr = navigator.xr;
  if (!xr || !(await xr.isSessionSupported('immersive-ar').catch(() => false))) return status('Open this page in the browser on your Quest.');
  const canvas = document.createElement('canvas');
  const g = canvas.getContext('webgl2', { xrCompatible: true, alpha: true, antialias: true }) as WebGL2RenderingContext;
  const renderer = new WebGLRenderer({ canvas, context: g, alpha: true, antialias: true });
  renderer.setClearAlpha(0);
  renderer.xr.enabled = true;
  // Like the app: an unbounded space, so Quest draws no boundary.
  const session = await xr.requestSession('immersive-ar', {
    requiredFeatures: ['local-floor'],
    optionalFeatures: ['unbounded', 'depth-sensing', 'hand-tracking', 'layers'],
    depthSensing: { usagePreference: ['gpu-optimized', 'cpu-optimized'], dataFormatPreference: ['float32', 'unsigned-short', 'luminance-alpha'] },
  } as unknown as XRSessionInit);
  const features = (session as unknown as { enabledFeatures?: string[] }).enabledFeatures;
  depthReport.space = features?.includes('unbounded') ? 'unbounded' : 'local-floor';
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

  const began = performance.now(), since = () => Math.round(performance.now() - began);
  const scene = new Scene(), camera = new PerspectiveCamera();
  const lineShape = new Shape(WHITE, 0.95, 7), fill = new Shape(GREEN, 0.18, 1), edges = new Shape(GREEN, 0.95, 2);
  scene.add(lineShape.mesh, fill.mesh, edges.mesh);
  const labels = Array.from({ length: 16 }, () => { const c = new Card(384, 112, 0.34, 5); c.mesh.visible = false; scene.add(c.mesh); return c; });
  const lineLabel = new Card(384, 112, 0.34, 8);
  lineLabel.mesh.visible = false; scene.add(lineLabel.mesh);
  const panel = new Card(1024, 340, 0.5, 10);
  scene.add(panel.mesh);
  const tip = new Mesh(new SphereGeometry(0.009), new MeshBasicMaterial({ color: WHITE, depthTest: false }));
  tip.renderOrder = 12; tip.visible = false; scene.add(tip);
  const hands = [0, 1].map((i) => {
    const c = renderer.xr.getController(i);
    const beam = new Line(new BufferGeometry().setFromPoints([new Vector3(), new Vector3(0, 0, -1)]), new LineBasicMaterial({ color: WHITE, transparent: true, opacity: 0.6, depthTest: false }));
    beam.renderOrder = 11; beam.scale.z = 0.6;
    c.add(beam); c.visible = false; scene.add(c);
    return c;
  });

  /** The newest depth picture; the line under way, being looked along; and the one shown where you aim before that. */
  let newest: DepthView | null = null, going: LineFit | null = null, aimed: LineFit | null = null;
  let aimedAt = 0, triedAt = 0, turned = false, ended = false, trouble = '', aiming = hands[1]!;
  let said: { text: string; until: number } | null = null;
  const say = (text: string) => { said = { text, until: performance.now() + 3000 }; };

  const ray = new Raycaster(), o = new Vector3(), d = new Vector3(), q = new Quaternion();
  const cast = (hand: Object3D) => { o.setFromMatrixPosition(hand.matrixWorld); d.set(0, 0, -1).applyQuaternion(hand.getWorldQuaternion(q)); ray.set(o, d); };
  /** Where the ray meets the card, and the button there. */
  const onPanel = () => {
    const hit = ray.intersectObject(panel.mesh)[0];
    if (!hit?.uv) return null;
    const x = hit.uv.x * 1024, y = (1 - hit.uv.y) * 340;
    return { point: hit.point, id: y > 190 && y < 320 ? BUTTONS.find((b) => x > b.x && x < b.x + b.w)?.id ?? null : null };
  };
  /** A line on the wall the ray meets, at that height. */
  const lineAt = (): LineFit | null => {
    const t = newest && rayHitDepth(newest, o.toArray(), d.toArray());
    if (!newest || !t) return null;
    const spot = o.clone().addScaledVector(d, t).toArray(), wall = wallAt(newest, spot, o.toArray());
    if (!wall) return null;
    const f = new LineFit(spot, wall.n);
    f.add(newest);
    return f.span() > 0 ? f : null;
  };
  const showLine = (f: LineFit | null, color: number) => {
    const out: number[] = [];
    lineLabel.mesh.visible = !!f && f === going;
    if (f) {
      const l = f.line(), s = f.span(), [ca, cb] = f.corners();
      upright(out, l, 0, s, f.h - 0.02, f.h + 0.02);
      // An end that has reached its corner gets a tall mark.
      if (f === going && ca) upright(out, l, 0, 0.04, f.h - 0.2, f.h + 0.2);
      if (f === going && cb) upright(out, l, s - 0.04, s, f.h - 0.2, f.h + 0.2);
      if (f === going) {
        write(lineLabel, feet(s), 'rgba(80,66,8,.93)');
        lineLabel.mesh.position.set(l.at[0] + l.n[0] * 0.05, f.h - 0.2, l.at[1] + l.n[1] * 0.05);
        lineLabel.mesh.rotation.y = Math.atan2(l.n[0], l.n[1]);
      }
    }
    lineShape.set(out, color);
  };
  const write = (card: Card, text: string, back: string) => card.draw(text, (c) => {
    c.font = '600 60px system-ui, sans-serif';
    const w = Math.min(380, c.measureText(text).width + 56);
    pill(c, (384 - w) / 2, 6, w, 100, 34, back);
    c.fillStyle = '#fff'; c.fillText(text, 192, 58, 350);
  });
  const showRoom = () => {
    const f: number[] = [], e: number[] = [], h = top(), walls = room.walls(), k = 0.025;
    walls.forEach((w) => {
      const l = long(w);
      upright(f, w, 0, l, 0, h);
      upright(e, w, 0, l, 0, k); upright(e, w, 0, l, h - k, h);
      upright(e, w, 0, k, 0, h); upright(e, w, l - k, l, 0, h);
    });
    fill.set(f); edges.set(e);
    labels.forEach((c, i) => {
      const w = walls[i];
      c.mesh.visible = !!w;
      if (!w) return;
      write(c, feet(long(w)), 'rgba(12,60,50,.93)');
      c.mesh.position.set((w.a[0] + w.b[0]) / 2 + w.n[0] * 0.05, 1.5, (w.a[1] + w.b[1]) / 2 + w.n[1] * 0.05);
      c.mesh.rotation.y = Math.atan2(w.n[0], w.n[1]);
    });
  };
  const lock = (by: 'corners' | 'trigger') => {
    if (!going) return;
    const l = going.line();
    room.add({ a: l.a, b: l.b, n: l.n });
    events.push({ at: since(), lock: { by, ...l, h: going.h, span: going.span(), corners: going.corners(), pictures: going.pictures } });
    going = null; aimed = null;
    showLine(null, WHITE); showRoom();
    say(`Locked. ${room.count} wall${room.count === 1 ? '' : 's'} so far.`);
  };

  for (const hand of hands) hand.addEventListener('select' as never, () => {
    aiming = hand;
    cast(hand);
    const at = since(), card = onPanel();
    if (card?.id === 'done') return void session.end();
    if (card?.id === 'undo') {
      events.push({ at, undo: going ? 'line' : 'wall' });
      if (going) { going = null; showLine(null, WHITE); say('Line dropped'); } else { room.undo(); showRoom(); }
      return;
    }
    if (card) return;
    if (going) return going.span() < SHORTEST ? say('Look along the wall a bit more') : lock('trigger');
    // What was showing is what you get, even if the hand moved a little on the pull.
    going = lineAt() ?? aimed;
    events.push({ at, start: { o: o.toArray(), d: d.toArray(), h: going?.h ?? null } });
    if (!going) return say('No flat wall there. Aim at a bare part.');
    showLine(going, YELLOW);
  });

  /** Which way up the headset sends its pictures: settled by the first few, by which way puts the floor underfoot. */
  let flip: boolean | null = null, up = 0, down = 0, votes = 0;
  const arrived = (f: RawDepth) => {
    if (flip === null) {
      up += floorFit(decode(f, false)); down += floorFit(decode(f, true));
      if (++votes >= 4 && (Math.abs(up - down) >= 0.4 || votes >= 20)) { flip = down > up; depthReport.flip = flip; }
    }
    newest = decode(f, flip ?? true);
    if (flip === null) return;
    const h = top();
    ceiling.add(newest);
    if (room.count && Math.abs(top() - h) > 0.01) showRoom();
    if (!going) return;
    going.add(newest);
    showLine(going, YELLOW);
    if (going.span() >= SHORTEST && going.corners().every(Boolean)) lock('corners');
  };

  const was = new Quaternion(), wasAt = new Vector3(), is = new Quaternion(), isAt = new Vector3();
  const head = new Vector3(), want = new Vector3(), look = new Vector3(), aside = new Vector3();
  let before = 0, last = -1e9, none = 0, placed = false, coming = false, hurried = -1e9;
  renderer.setAnimationLoop((now, frame) => {
    if (!frame || ended) return;
    leveller.update(session as unknown as LevelSession, frame as unknown as LevelFrame);
    const viewer = frame.getViewerPose(renderer.xr.getReferenceSpace()!), view = viewer?.views[0];
    if (viewer && view) {
      // Turning fast, the picture and the head's place no longer go together.
      const { orientation: r, position: s } = viewer.transform, dt = Math.max(0.001, (now - before) / 1000);
      is.set(r.x, r.y, r.z, r.w); isAt.set(s.x, s.y, s.z);
      const steady = is.angleTo(was) / dt < 1.3 && isAt.distanceTo(wasAt) / dt < 1.3;
      was.copy(is); wasAt.copy(isAt); before = now;
      if (!steady) hurried = now;
      if (steady && level.ready && now - last > EVERY_MS) {
        last = now;
        const job = takeDepth(g, session, frame, view, (renderer.xr as unknown as { getBinding(): DepthBinding | null }).getBinding());
        const at = since(), pose = Array.from(viewer.transform.matrix);
        if (!job) none++;
        else job.then((f) => { if (ended) return; if (taken.length < MOST) taken.push({ ...f, at, head: pose }); arrived(f); }).catch((e: Error) => { trouble = e.message; });
      }
    }
    turned = now - hurried < 600 && now - last > 700;

    // The card stays put until you turn away from it, then comes along.
    const eye = renderer.xr.getCamera();
    head.setFromMatrixPosition(eye.matrixWorld);
    look.set(0, 0, -1).applyQuaternion(eye.getWorldQuaternion(q)); look.y = 0; look.normalize();
    want.copy(head).addScaledVector(look, 0.95); want.y = head.y - 0.45;
    aside.copy(panel.mesh.position).sub(head); aside.y = 0; aside.normalize();
    if (!placed) { panel.mesh.position.copy(want); placed = true; }
    if (aside.dot(look) < 0.72 || panel.mesh.position.distanceTo(want) > 1.2) coming = true;
    if (coming) { panel.mesh.position.lerp(want, 0.12); coming = panel.mesh.position.distanceTo(want) > 0.03; }
    panel.mesh.lookAt(head);

    // The hand that last pulled does the aiming, or the other one when that is put down.
    if (!aiming.visible) aiming = hands.find((h) => h.visible) ?? aiming;
    let over: string | null = null;
    tip.visible = false;
    if (aiming.visible) {
      cast(aiming);
      const card = onPanel();
      if (card) { over = card.id; tip.position.copy(card.point); tip.visible = true; }
      if (!going && now - triedAt > 120) {
        triedAt = now;
        const f = card ? null : lineAt();
        if (f) { aimed = f; aimedAt = now; showLine(f, WHITE); }
        else if (card || now - aimedAt > 400) { aimed = null; showLine(null, WHITE); }
      }
    } else if (!going && aimed) { aimed = null; showLine(null, WHITE); }
    for (const c of [...labels, lineLabel]) if (c.mesh.visible) c.mesh.scale.setScalar(Math.max(1, c.mesh.position.distanceTo(head) / 1.5));

    if (said && performance.now() > said.until) said = null;
    const text = trouble ? `Trouble: ${trouble}` : !taken.length ? (none > 12 ? 'This headset gives no depth here' : 'Starting...')
      : turned ? 'Turn a little slower' : said ? said.text
      : going ? 'Look to both ends of the wall' : aimed ? 'Pull the trigger to start this wall' : 'Aim high on a bare wall';
    panel.draw(`${text}|${over}|${!!going}`, (c) => {
      pill(c, 0, 0, 1024, 340, 44, 'rgba(24,27,31,.94)');
      c.fillStyle = '#fff'; c.font = '600 54px system-ui, sans-serif'; c.fillText(text, 512, 98, 940);
      c.font = '600 46px system-ui, sans-serif';
      for (const b of BUTTONS) {
        pill(c, b.x, 190, b.w, 118, 58, over === b.id ? '#5b6570' : b.id === 'done' ? '#2f9f83' : '#3b4148');
        c.fillStyle = '#fff'; c.fillText(b.id === 'undo' && going ? 'Drop line' : b.text, b.x + b.w / 2, 250);
      }
    });
    renderer.render(scene, camera);
  });
  session.addEventListener('end', () => {
    ended = true;
    renderer.setAnimationLoop(null);
    Object.assign(depthReport, { trouble, none, upVotes: up, downVotes: down, ua: navigator.userAgent, features });
    renderer.dispose();
    finish();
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
      `<line x1="${w.a[0]}" y1="${w.a[1]}" x2="${w.b[0]}" y2="${w.b[1]}" stroke="#46e2bc" stroke-width=".06" stroke-linecap="round"/><text x="${(w.a[0] + w.b[0]) / 2 + w.n[0] * 0.3}" y="${(w.a[1] + w.b[1]) / 2 + w.n[1] * 0.3}" font-size=".2" text-anchor="middle" dominant-baseline="middle" fill="#e9ebee">${feet(long(w))}</text>`).join('')}</svg>`;
  }
  const h = ceiling.height();
  el('summary').textContent = `${walls.length} wall${walls.length === 1 ? '' : 's'}${h ? `, ceiling ${feet(h)}` : ''}.`;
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

el('start').addEventListener('click', () => void start().catch((e: Error) => { status(`It could not start: ${e.message}`); el<HTMLButtonElement>('start').disabled = false; }));
