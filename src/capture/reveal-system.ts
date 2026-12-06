import {
  AlwaysDepth,
  BackSide,
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  createSystem,
  CustomBlending,
  DepthOccludable,
  FrontSide,
  Frustum,
  Matrix4,
  Sphere,
  Group,
  Mesh,
  MeshBasicMaterial,
  OcclusionShadersMode,
  OneMinusSrcAlphaFactor,
  ShapeUtils,
  Vector2,
  SrcAlphaFactor,
  Vector3,
  VisibilityState,
  type Entity,
} from '@iwsdk/core';
import { planToWorld } from '../core/alignment.js';
import { ccw, outlineBounds, REVEAL_SLACK_IN, revealShapes, wallBand, type RevealShape } from '../core/reveal.js';
import { captureObjectPose } from '../core/scanFit.js';
import { debugLog } from '../app/debug-report.js';
import { perfContext, revealWork } from '../app/perf-probe.js';
import { PLAN_SPACE, planSpace, planSpaceEntity, roomState } from '../app/plan-space.js';
import { revealClip, writeClipUniforms, type ClipWindow } from './reveal-clip.js';
import { INCH_M } from '../core/units.js';
import { appContext } from '../app/context.js';
import { AppState, Tool } from '../app-state-component.js';
import { surfaceProbe } from '../tools/surface-probe.js';
import { captureService } from './capture-service.js';
import { cutWindows } from './cut-windows.js';
import { SplatSystem } from './splat-system.js';

/** X-ray window: width and height, and how deep behind the surface it looks, meters. */
const XRAY_SIZE_M = 0.9;
const XRAY_DEPTH_M = 0.35;
/** How long the X-ray window stays after letting go, seconds (so it doesn't blink). */
const XRAY_LINGER_S = 0.15;
/** The window's front face sits this far in front of the wall, so the wall itself never covers it, meters. */
const FRONT_PAD_M = 0.05;

/** A window through the real room: a prism drawn three ways (see RevealSystem). */
interface Window {
  /** Its own prism geometry (plan windows), or null for the shared unit box (X-ray). */
  geometry: BufferGeometry | null;
  mask: Mesh;
  maskEntity: Entity;
  plug: Mesh;
  /** What the splat shader clips against: the wall frame, the slab and the outline. */
  clip: ClipWindow;
  /**
   * Plan windows live in plan space (under planSpace, which carries the room
   * pose), so a room-pose correction moves them without a rebuild; X-ray
   * lives in the room. Centre, turn and clip are in that space.
   */
  inPlan: boolean;
  /** Bounding box (centre, turn, half sizes): the inside and in-view tests. */
  center: Vector3;
  rotY: number;
  half: Vector3;
  /** What it was built from (the cut's shape and the scan's placement): reused while that holds. */
  key?: string;
  measured?: boolean;
  noView?: boolean;
}

/**
 * See-through: where the plan takes real structure away (a removed real wall,
 * a door or a cut-out of any shape in one) or where you X-ray, the photo scan
 * shows what is behind it, as a hole through the whole wall.
 *
 * Each window is a slab through the wall (its two faces worked out from the
 * scan's own surfaces near the cut, so a thicker wall or a picture frame is
 * inside it; the modelled thickness where the scan has nothing) with the cut's
 * outline. Three draws before anything else (no stencil):
 *  1. mask: the slab prism's near faces, drawn dark and see-through (so a
 *     window with nothing scanned behind it reads as "gone"), writing depth,
 *     and hidden by real things in front of it (depth occlusion);
 *  2. the splat, drawn only where it is *behind* that depth (greater), and
 *     only splats the eye sees through the outline on both faces of the slab,
 *     beyond its far face (clipped per splat and per eye in Spark's shader):
 *     the wall's surface, frames on it and this side's room never show;
 *  3. plug: the prism's far faces, writing depth, so plan walls drawn later
 *     still show beyond the window but not inside the wall's thickness.
 */
export class RevealSystem extends createSystem({
  app: { required: [AppState] },
}) {
  private root = new Group();
  /** World-space scan wall surfaces, for the slab estimate (cached per capture and alignment). */
  private points: Float32Array | null = null;
  private pointsKey = '';
  private clipDirty = true;
  private windows: Window[] = [];
  private xray: Window | null = null;
  private xrayLeft = 0;
  private key = '';
  private geo = new BoxGeometry(2, 2, 2);
  private maskMat!: MeshBasicMaterial;
  private plugMat!: MeshBasicMaterial;
  private eye = new Vector3();
  private local = new Vector3();
  private splat: SplatSystem | undefined;

  init(): void {
    this.root.name = 'Reveal';
    this.world.createTransformEntity(this.root);
    this.maskMat = new MeshBasicMaterial({
      color: 0x050505,
      opacity: 0.6,
      transparent: false, // stays in the opaque list so it draws before everything (renderOrder)
      blending: CustomBlending,
      blendSrc: SrcAlphaFactor,
      blendDst: OneMinusSrcAlphaFactor,
      depthWrite: true,
      side: FrontSide,
    });
    this.plugMat = new MeshBasicMaterial({ colorWrite: false, depthWrite: true, depthFunc: AlwaysDepth, side: BackSide });
    this.cleanupFuncs.push(() => this.clear());
  }

  update(delta: number): void {
    const app = this.queries.app.entities.values().next().value;
    if (!app) return;
    const capture = captureService.current;
    const inXR = this.world.visibilityState.peek() !== VisibilityState.NonImmersive;
    // Built while there is a placed photo scan; shown only while the room's place
    // is trusted. A moment of doubt (re-entry, a reference reset) hides them,
    // it doesn't tear them down and rebuild them (that would blink).
    const built = inXR && !!capture?.meta.hasSplat && !!capture.meta.pose;
    const usable = built && roomState.ready;
    // Cuts waiting on an unplaced scan say so (once per new cut or capture),
    // instead of silently showing nothing.
    const unplaced = inXR && this.shapes.length > 0 && !!capture?.meta.hasSplat && !capture.meta.pose;
    const hintKey = unplaced ? `${capture!.meta.importedAt}#${this.shapes.length}` : '';
    if (hintKey !== this.unplacedHint) {
      this.unplacedHint = hintKey;
      if (hintKey)
        app.setValue(
          AppState,
          'message',
          captureService.candidate
            ? 'Cut-outs show the photo scan, and its fit is not accepted yet: open Scan and press Done when it lines up.'
            : 'Cut-outs show the photo scan, and it is not lined up with the room yet: open Scan to place it.',
        );
    }
    // Why cut-outs are (not) working, for the debug report.
    debugLog.live.revealReady = !capture ? 'no capture' : !capture.meta.hasSplat ? 'capture has no photo scan' : !capture.meta.pose ? (captureService.candidate ? 'scan fit proposed but not accepted (press Done)' : 'scan not placed') : !roomState.ready ? 'waiting for room position' : 'ready';
    const { transform, session } = appContext();
    const plan = session.store.plan;

    // Windows follow the cuts and the scan's placement only: an unrelated edit
    // (a pin, another wall) leaves them, and their wall-depth estimate, alone.
    const pose = capture?.meta.pose;
    if (plan.updatedAt !== this.shapesAt) {
      this.shapesAt = plan.updatedAt;
      this.shapes = revealShapes(plan);
      this.shapesKey = this.shapes.map(shapeKey).join('|');
    }
    // Not the room pose: windows are in plan space, and planSpace moves them.
    void transform;
    const placed = built && pose ? `${capture.meta.importedAt}:${pose.x},${pose.y},${pose.yaw}` : '';
    const key = placed ? `${placed}#${this.shapesKey}` : '';
    if (key !== this.key) {
      this.key = key;
      this.placedKey = placed;
      this.rebuild(built ? this.shapes : []);
    }

    this.updateXray(app, usable, delta);
    cutWindows.xray = !!this.xray;

    // Photo check draws the whole splat normally; it wins over windows.
    const photo = !!app.getValue(AppState, 'splatPhoto');
    const count = this.windows.length + (this.xray ? 1 : 0);
    const showWindows = usable && !photo && count > 0;
    this.root.visible = showWindows;
    app.setValue(AppState, 'revealCount', usable ? count : 0);
    // Only windows in view are clipped against, and with none in view the splat isn't drawn at all.
    const inView = showWindows ? this.inView() : this.none;
    perfContext.cutsInView = inView.length;
    perfContext.cuts = showWindows ? count : 0;
    this.splat ??= this.world.getSystem(SplatSystem)!;
    this.splat?.setMode(photo ? 'photo' : inView.length ? 'reveal' : 'off');

    for (const w of this.all()) {
      w.mask.visible = showWindows;
      w.plug.visible = showWindows;
    }
    this.writeClip(inView);
    if (showWindows) {
      // Standing inside a window box (walking through a removed wall), its near
      // faces are behind you: use its far faces as the mask instead.
      this.world.camera.getWorldPosition(this.eye);
      this.toPlan(this.eye, this.eyePlan);
      for (const w of this.all()) {
        const inside = this.inside(w, w.inPlan ? this.eyePlan : this.eye);
        w.mask.material = inside ? this.maskInside : this.maskMat;
      }
    }
  }

  private get maskInside(): MeshBasicMaterial {
    if (!this._maskInside) {
      this._maskInside = this.maskMat.clone();
      this._maskInside.side = BackSide;
    }
    return this._maskInside;
  }
  private _maskInside: MeshBasicMaterial | null = null;

  private *all(): Iterable<Window> {
    yield* this.windows;
    if (this.xray) yield this.xray;
  }

  private updateXray(app: Entity, usable: boolean, delta: number): void {
    const holding = usable && app.getValue(AppState, 'tool') === Tool.Xray && this.input.xr.getSelectState('right').active;
    if (holding && surfaceProbe.hit) {
      if (!this.xray) this.xray = this.makeWindow('xray', null, false);
      this.placeXray(this.xray);
      this.xrayLeft = XRAY_LINGER_S;
    } else if (this.xray) {
      this.xrayLeft -= delta;
      if (this.xrayLeft <= 0) {
        this.dropWindow(this.xray);
        this.xray = null;
      }
    }
  }

  /** The X-ray box sits on the surface you point at, reaching into it. */
  private placeXray(w: Window): void {
    const n = surfaceProbe.n;
    const p = surfaceProbe.p;
    // Walls only turn about Y: face the box along the surface normal's floor direction.
    let nx = n.x;
    let nz = n.z;
    const len = Math.hypot(nx, nz);
    if (len < 0.3) {
      // Pointing at the floor or ceiling: look along the ray instead.
      this.player.raySpaces.right.getWorldDirection(this.local);
      nx = this.local.x;
      nz = this.local.z;
    } else {
      nx /= len;
      nz /= len;
    }
    const halfDepth = (XRAY_DEPTH_M + FRONT_PAD_M) / 2;
    // Box centre: from FRONT_PAD in front of the surface to XRAY_DEPTH behind it.
    const off = FRONT_PAD_M - halfDepth;
    w.center.set(p.x + nx * off, p.y, p.z + nz * off);
    // Box local X runs across the wall, local Z along the normal.
    w.rotY = Math.atan2(nx, nz);
    w.half.set(XRAY_SIZE_M / 2, XRAY_SIZE_M / 2, halfDepth);
    this.poseUnitBox(w);
    // Clip: along the surface (local x) from the box's left edge, across along the normal.
    const dx = Math.cos(w.rotY), dz = -Math.sin(w.rotY);
    const h = XRAY_SIZE_M / 2;
    w.clip = {
      ox: w.center.x - dx * h,
      oz: w.center.z - dz * h,
      dx,
      dz,
      b0: -halfDepth,
      b1: halfDepth,
      outline: [
        { u: 0, v: w.center.y - h },
        { u: 2 * h, v: w.center.y - h },
        { u: 2 * h, v: w.center.y + h },
        { u: 0, v: w.center.y + h },
      ],
    };
    this.clipDirty = true;
  }

  private shapes: RevealShape[] = [];
  private shapesAt = '';
  private shapesKey = '';
  private placedKey = '';

  /** Bring the windows in line with the cuts, rebuilding only those whose cut or placement changed (timed for the perf probe). */
  private rebuild(shapes: RevealShape[]): void {
    const t0 = performance.now();
    const before = this.windows;
    const keep = new Map(before.map((w) => [w.key, w]));
    const next: Window[] = [];
    let built = 0;
    let measured = 0;
    let noView = 0;
    for (const shape of shapes) {
      const k = `${this.placedKey}#${shapeKey(shape)}`;
      let w = keep.get(k);
      if (w) keep.delete(k);
      else {
        w = this.buildWindow(shape, k);
        built++;
      }
      if (w.measured) measured++;
      if (w.noView) noView++;
      next.push(w);
    }
    for (const w of keep.values()) this.dropWindow(w);
    this.windows = next;
    this.clipDirty = true;
    // For the splat system: only what these cuts can show needs drawing.
    const planWindows = next.filter((w) => w.inPlan);
    cutWindows.windows = planWindows.map((w) => w.clip);
    cutWindows.key = `${this.placedKey}#${planWindows.map((w) => `${w.key}@${w.clip.b0.toFixed(3)},${w.clip.b1.toFixed(3)}`).join('|')}`;
    const ms = performance.now() - t0;
    if (built) {
      revealWork.rebuilds += built;
      revealWork.ms += ms;
      revealWork.worstMs = Math.max(revealWork.worstMs, ms);
    }
    debugLog.live.reveal = `${shapes.length} windows, ${measured} measured from the scan, ${noView} with nothing scanned behind`;
    if (built) console.info(`[reveal] built ${built} of ${shapes.length} windows in ${ms.toFixed(1)} ms; ${debugLog.live.reveal}; slabs ${this.windows.map((x) => `${x.clip.b0.toFixed(2)}..${x.clip.b1.toFixed(2)}`).join(', ')}`);
    if (noView > 0 && noView !== this.noViewSaid) {
      this.queries.app.entities.values().next().value?.setValue(
        AppState,
        'message',
        noView === 1 ? 'Nothing was scanned behind one cut, so it shows dark.' : `Nothing was scanned behind ${noView} cuts, so they show dark.`,
      );
    }
    this.noViewSaid = noView;
  }

  /** One window: its slab through the wall from the scan near the cut (the costly part), prism and clip. */
  private buildWindow(shape: RevealShape, key: string): Window {
    const t = PLAN_SPACE; // built in plan space
    const points = this.scanPoints();
    {
      // Plan angle a maps to world rotation -(theta + a) (see captureObjectPose);
      // the wall's local x is then (cos, -sin) in world x, z and its left normal local z.
      const rotY = -(t.theta + shape.angle);
      const a = planToWorld(t, { x: shape.ax, y: shape.ay });
      const d = { x: Math.cos(rotY), z: -Math.sin(rotY) };
      const outline = shape.outline.map((p) => ({ u: p.u * INCH_M, v: p.v * INCH_M }));
      const modeledHalf = (shape.depth / 2 - REVEAL_SLACK_IN) * INCH_M;
      const band = wallBand(points, { x: a.x, z: a.z }, d, shape.outline, modeledHalf);
      const w = this.makeWindow(`${shape.why}:${shape.wallId}`, prismGeometry(shape.outline, band.b0 - FRONT_PAD_M, band.b1 + FRONT_PAD_M), true);
      w.key = key;
      w.measured = band.measured;
      w.noView = !!points && !band.behindNeg && !band.behindPos;
      w.rotY = rotY;
      for (const m of [w.mask, w.plug]) {
        m.position.set(a.x, 0, a.z);
        m.rotation.set(0, w.rotY, 0);
      }
      w.clip = { ox: a.x, oz: a.z, dx: d.x, dz: d.z, b0: band.b0, b1: band.b1, outline };
      const b = outlineBounds(shape.outline);
      const um = (b.u0 + b.u1) / 2;
      const across = (band.b0 + band.b1) / 2;
      const c = planToWorld(t, { x: shape.ax + Math.cos(shape.angle) * um, y: shape.ay + Math.sin(shape.angle) * um });
      w.center.set(c.x - d.z * across, ((b.v0 + b.v1) / 2) * INCH_M, c.z + d.x * across);
      w.half.set(((b.u1 - b.u0) / 2) * INCH_M, ((b.v1 - b.v0) / 2) * INCH_M, (band.b1 - band.b0) / 2);
      return w;
    }
  }
  private noViewSaid = 0;

  /** The scan's wall surfaces in world meters, moved by the current alignment. */
  private scanPoints(): Float32Array | null {
    const capture = captureService.current;
    const pose = capture?.meta.pose;
    if (!capture || !pose) return null;
    const t = PLAN_SPACE; // plan space, like the windows
    const key = `${capture.meta.importedAt}:${pose.x},${pose.y},${pose.yaw}`;
    if (key === this.pointsKey) return this.points;
    const o = captureObjectPose(t, pose, capture.meta.analysis.floorY);
    const c = Math.cos(o.rotY);
    const s = Math.sin(o.rotY);
    const src = capture.walls;
    const out = new Float32Array(src.length);
    for (let i = 0; i + 2 < src.length; i += 3) {
      const x = src[i]!, y = src[i + 1]!, z = src[i + 2]!;
      out[i] = c * x + s * z + o.x;
      out[i + 1] = y + o.y;
      out[i + 2] = -s * x + c * z + o.z;
    }
    this.points = out;
    this.pointsKey = key;
    return out;
  }

  /** Windows the camera (both eyes) can see this frame. */
  private inView(): Window[] {
    const xr = this.world.renderer.xr;
    const cam = xr.isPresenting ? xr.getCamera() : this.world.camera;
    this.viewProj.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.viewProj);
    const out = this.inViewBuf;
    out.length = 0;
    for (const w of this.all()) {
      if (w.inPlan) this.toWorld(w.center, this.sphere.center);
      else this.sphere.center.copy(w.center);
      // Hysteresis at the edge of view: it comes into view at its own size and
      // only leaves once clearly out, so turning slowly past it can't make it
      // flick on and off from frame to frame.
      const was = this.lastInView.includes(w);
      this.sphere.radius = w.half.length() * (was ? 1.25 : 1) + (was ? 0.3 : 0);
      if (this.frustum.intersectsSphere(this.sphere)) out.push(w);
    }
    return out;
  }
  private readonly none: Window[] = [];
  private frustum = new Frustum();
  private viewProj = new Matrix4();
  private sphere = new Sphere();
  private lastInView: Window[] = [];
  private clipPose = '';
  private eyePlan = new Vector3();

  /** Plan space to room (planSpace's pose), and back. */
  private toWorld(p: Vector3, out: Vector3): Vector3 {
    const t = appContext().transform;
    const c = Math.cos(t.theta), s = Math.sin(t.theta);
    return out.set(c * p.x - s * p.z + t.tx, p.y, s * p.x + c * p.z + t.tz);
  }
  private toPlan(p: Vector3, out: Vector3): Vector3 {
    const t = appContext().transform;
    const c = Math.cos(t.theta), s = Math.sin(t.theta);
    const dx = p.x - t.tx, dz = p.z - t.tz;
    return out.set(c * dx + s * dz, p.y, -s * dx + c * dz);
  }
  private inViewBuf: Window[] = [];
  private unplacedHint = '';

  /** Hand the windows in view to the splat shader (none in photo check or when nothing shows). */
  private writeClip(list: Window[]): void {
    const same = list.length === this.lastInView.length && list.every((w, i) => w === this.lastInView[i]);
    // The shader works in room coordinates: a room-pose change moves plan windows' clips too.
    const t = appContext().transform;
    const tKey = `${t.theta},${t.tx},${t.tz}`;
    if (!this.clipDirty && same && tKey === this.clipPose) return;
    this.clipDirty = false;
    this.clipPose = tKey;
    this.lastInView = [...list];
    const n = writeClipUniforms(revealClip, list.map((w) => (w.inPlan ? clipToWorld(w.clip, t) : w.clip)));
    debugLog.live.revealInView = `${n} of ${this.windows.length + (this.xray ? 1 : 0)}`;
    if (n < list.length) console.warn(`[reveal] only ${n} of ${list.length} see-through windows in view can be shown at once`);
  }

  /** X-ray: the shared unit box, scaled; a little extra depth so the surface never pokes through. */
  private poseUnitBox(w: Window): void {
    for (const m of [w.mask, w.plug]) {
      m.position.copy(w.center);
      m.rotation.set(0, w.rotY, 0);
      m.scale.set(w.half.x, w.half.y, w.half.z);
    }
  }

  private makeWindow(name: string, geometry: BufferGeometry | null, inPlan: boolean): Window {
    const mask = new Mesh(geometry ?? this.geo, this.maskMat);
    mask.name = `RevealMask:${name}`;
    mask.renderOrder = -100;
    mask.frustumCulled = false;
    const maskEntity = inPlan ? this.world.createTransformEntity(mask, { parent: planSpaceEntity(this.world as never) }) : this.world.createTransformEntity(mask);
    // Real things in front of the window (you, furniture) hide it, and so the splat.
    maskEntity.addComponent(DepthOccludable, { mode: OcclusionShadersMode.HardOcclusion });
    const plug = new Mesh(geometry ?? this.geo, this.plugMat);
    plug.name = `RevealPlug:${name}`;
    plug.renderOrder = -98;
    plug.frustumCulled = false;
    (inPlan ? planSpace : this.root).add(plug);
    this.clipDirty = true;
    const clip: ClipWindow = { ox: 0, oz: 0, dx: 1, dz: 0, b0: 0, b1: 0, outline: [] };
    return { geometry, mask, maskEntity, plug, clip, inPlan, center: new Vector3(), rotY: 0, half: new Vector3(1, 1, 1) };
  }

  private dropWindow(w: Window): void {
    w.maskEntity.dispose();
    w.plug.removeFromParent();
    w.geometry?.dispose();
    this.clipDirty = true;
  }

  /** Near enough to inside the window's box (its bounding box, with room for your head). */
  private inside(w: Window, p: Vector3): boolean {
    this.local.copy(p).sub(w.center);
    const c = Math.cos(-w.rotY);
    const s = Math.sin(-w.rotY);
    const x = c * this.local.x + s * this.local.z;
    const z = -s * this.local.x + c * this.local.z;
    return Math.abs(x) < w.half.x + 0.1 && Math.abs(this.local.y) < w.half.y + 0.1 && Math.abs(z) < w.half.z + FRONT_PAD_M + 0.1;
  }

  private clear(): void {
    for (const w of this.all()) this.dropWindow(w);
    this.windows = [];
    this.xray = null;
  }
}

/**
 * A prism from an outline on the wall's face (u, v inches), from z0 to z1
 * meters across, in the wall's frame: x along the wall, y up, z across.
 * Faces point outward so the near faces are the front faces from either side.
 */
function prismGeometry(outline: { u: number; v: number }[], z0: number, z1: number): BufferGeometry {
  const pts = ccw(outline).map((p) => new Vector2(p.u * INCH_M, p.v * INCH_M));
  const tris = ShapeUtils.triangulateShape(pts, []);
  const out: number[] = [];
  const v = (p: Vector2, z: number) => out.push(p.x, p.y, z);
  for (const [i, j, k] of tris) {
    // Front cap (+z) counter-clockwise seen from +z; back cap reversed.
    const a = pts[i]!, b = pts[j]!, c = pts[k]!;
    const front = ShapeUtils.isClockWise([a, b, c]) ? [a, c, b] : [a, b, c];
    for (const p of front) v(p, z1);
    for (const p of [...front].reverse()) v(p, z0);
  }
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i]!, q = pts[(i + 1) % pts.length]!;
    v(p, z1), v(p, z0), v(q, z0);
    v(p, z1), v(q, z0), v(q, z1);
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(out), 3));
  g.computeBoundingSphere();
  return g;
}

/** A cut's identity for reuse: which wall and where, its shape and depth (rounded so float noise doesn't rebuild). */
function shapeKey(s: RevealShape): string {
  const r = (v: number) => Math.round(v * 100) / 100;
  return `${s.why}:${s.wallId}:${r(s.ax)},${r(s.ay)},${r(s.angle * 1000)},${r(s.depth)}:${s.outline.map((p) => `${r(p.u)},${r(p.v)}`).join(' ')}`;
}

/** A plan-space window's clip in room coordinates (the wall frame turned and moved; the slab and outline are unchanged). */
function clipToWorld(c: ClipWindow, t: { theta: number; tx: number; tz: number }): ClipWindow {
  const cs = Math.cos(t.theta), sn = Math.sin(t.theta);
  return { ...c, ox: cs * c.ox - sn * c.oz + t.tx, oz: sn * c.ox + cs * c.oz + t.tz, dx: cs * c.dx - sn * c.dz, dz: sn * c.dx + cs * c.dz };
}
