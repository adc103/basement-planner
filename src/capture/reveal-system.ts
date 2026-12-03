import {
  AlwaysDepth,
  BackSide,
  BoxGeometry,
  createSystem,
  CustomBlending,
  DepthOccludable,
  FrontSide,
  Group,
  Mesh,
  MeshBasicMaterial,
  OcclusionShadersMode,
  OneMinusSrcAlphaFactor,
  SrcAlphaFactor,
  Vector3,
  VisibilityState,
  type Entity,
} from '@iwsdk/core';
import type { SplatEdit, SplatEditSdf } from '@sparkjsdev/spark';
import { planToWorld } from '../core/alignment.js';
import { revealBoxes, type RevealBox } from '../core/reveal.js';
import { INCH_M } from '../core/units.js';
import { appContext } from '../app/context.js';
import { AppState, Tool } from '../app-state-component.js';
import { surfaceProbe } from '../tools/surface-probe.js';
import { captureService } from './capture-service.js';
import { spark, SplatSystem } from './splat-system.js';

/** X-ray window: width and height, and how deep behind the surface it looks, meters. */
const XRAY_SIZE_M = 0.9;
const XRAY_DEPTH_M = 0.35;
/** How long the X-ray window stays after letting go, seconds (so it doesn't blink). */
const XRAY_LINGER_S = 0.15;
/** The window's front face sits this far in front of the wall, so the wall itself never covers it, meters. */
const FRONT_PAD_M = 0.05;

/** A window through the real room: a box drawn three ways (see RevealSystem). */
interface Window {
  mask: Mesh;
  maskEntity: Entity;
  plug: Mesh;
  /** Erase box in the scan; made once Spark has loaded. */
  sdf: SplatEditSdf | null;
  /** World-space centre, rotation and half sizes, for the inside test. */
  center: Vector3;
  rotY: number;
  half: Vector3;
}

/**
 * See-through: where the plan takes real structure away (a removed real wall,
 * a door cut into one, the top of a half wall) or where you X-ray, the photo
 * scan shows what is behind it.
 *
 * Done with depth alone, in three draws before anything else (no stencil):
 *  1. mask: the window box's near faces, drawn dark and see-through (so a
 *     window with no scan behind it reads as "gone"), writing depth, and
 *     hidden by real things in front of it (depth occlusion);
 *  2. the splat, drawn only where it is *behind* that depth (greater), so it
 *     appears inside windows and nowhere else; splats inside the wall itself
 *     are erased with a Spark edit box, so you see past the wall, not its face;
 *  3. plug: the box's far faces, writing depth, so plan walls drawn later
 *     still show beyond the window but not inside the wall's thickness.
 */
export class RevealSystem extends createSystem({
  app: { required: [AppState] },
}) {
  private root = new Group();
  private edit: SplatEdit | null = null;
  private editDirty = false;
  private windows: Window[] = [];
  private xray: Window | null = null;
  private xrayLeft = 0;
  private key = '';
  private geo = new BoxGeometry(2, 2, 2);
  private maskMat!: MeshBasicMaterial;
  private plugMat!: MeshBasicMaterial;
  private eye = new Vector3();
  private local = new Vector3();
  private splat!: SplatSystem;

  /**
   * One Spark edit erases the scan inside every window. It is replaced whenever
   * windows come or go: Spark keeps stale erase boxes after one is removed.
   */
  private refreshEdit(): void {
    if (!spark) return;
    if (!this.edit) this.editDirty = true; // Spark just arrived
    if (!this.editDirty) return;
    this.editDirty = false;
    this.edit?.removeFromParent();
    this.edit = new spark.SplatEdit({ rgbaBlendMode: spark.SplatEditRgbaBlendMode.MULTIPLY, softEdge: 0.02 });
    this.edit.name = 'RevealEdit';
    for (const w of this.all()) {
      w.sdf?.removeFromParent();
      w.sdf = new spark.SplatEditSdf({ type: spark.SplatEditSdfType.BOX, opacity: 0 });
      this.poseSdf(w);
      this.edit.addSdf(w.sdf);
      this.edit.add(w.sdf);
    }
    this.root.add(this.edit);
  }

  private poseSdf(w: Window): void {
    if (!w.sdf) return;
    w.sdf.position.copy(w.center);
    w.sdf.rotation.set(0, w.rotY, 0);
    w.sdf.scale.copy(w.half);
  }

  init(): void {
    this.root.name = 'Reveal';
    this.world.createTransformEntity(this.root);
    this.splat = this.world.getSystem(SplatSystem)!;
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
    const usable = inXR && !!capture?.meta.hasSplat && !!capture.meta.pose;
    const { transform, session } = appContext();
    const plan = session.store.plan;

    // Rebuild plan windows only when the plan or its placement changes.
    const key = usable ? `${plan.updatedAt}:${transform.theta},${transform.tx},${transform.tz}` : '';
    if (key !== this.key) {
      this.key = key;
      this.rebuild(usable ? revealBoxes(plan) : []);
    }

    this.updateXray(app, usable, delta);
    this.refreshEdit();

    // Photo check draws the whole splat normally; it wins over windows.
    const photo = !!app.getValue(AppState, 'splatPhoto');
    const count = this.windows.length + (this.xray ? 1 : 0);
    const showWindows = usable && !photo && count > 0;
    this.root.visible = showWindows;
    app.setValue(AppState, 'revealCount', usable ? count : 0);
    this.splat.setMode(photo ? 'photo' : showWindows ? 'reveal' : 'off');

    for (const w of this.all()) w.mask.visible = showWindows;
    if (showWindows) {
      // Standing inside a window box (walking through a removed wall), its near
      // faces are behind you: use its far faces as the mask instead.
      this.world.camera.getWorldPosition(this.eye);
      for (const w of this.all()) {
        const inside = this.inside(w, this.eye);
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
      if (!this.xray) this.xray = this.makeWindow('xray');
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
    this.applyPose(w, 0);
  }

  private rebuild(boxes: RevealBox[]): void {
    for (const w of this.windows) this.dropWindow(w);
    this.windows = [];
    const t = appContext().transform;
    for (const b of boxes) {
      const w = this.makeWindow(`${b.why}:${b.wallId}`);
      const c = planToWorld(t, { x: b.cx, y: b.cy });
      w.center.set(c.x, ((b.y0 + b.y1) / 2) * INCH_M, c.z);
      // Plan angle a maps to world rotation -(theta + a) (see captureObjectPose).
      w.rotY = -(t.theta + b.angle);
      w.half.set((b.length / 2) * INCH_M, ((b.y1 - b.y0) / 2) * INCH_M, (b.depth / 2) * INCH_M);
      this.applyPose(w, FRONT_PAD_M);
      this.windows.push(w);
    }
  }

  /**
   * Mask and plug get a little extra depth on each face so the wall's own
   * surface never pokes through; the erase box gets the plain size.
   */
  private applyPose(w: Window, pad: number): void {
    for (const m of [w.mask, w.plug]) {
      m.position.copy(w.center);
      m.rotation.set(0, w.rotY, 0);
      m.scale.set(w.half.x, w.half.y, w.half.z + pad);
    }
    this.poseSdf(w);
  }

  private makeWindow(name: string): Window {
    const mask = new Mesh(this.geo, this.maskMat);
    mask.name = `RevealMask:${name}`;
    mask.renderOrder = -100;
    mask.frustumCulled = false;
    const maskEntity = this.world.createTransformEntity(mask);
    // Real things in front of the window (you, furniture) hide it, and so the splat.
    maskEntity.addComponent(DepthOccludable, { mode: OcclusionShadersMode.HardOcclusion });
    const plug = new Mesh(this.geo, this.plugMat);
    plug.name = `RevealPlug:${name}`;
    plug.renderOrder = -98;
    plug.frustumCulled = false;
    this.root.add(plug);
    this.editDirty = true;
    return { mask, maskEntity, plug, sdf: null, center: new Vector3(), rotY: 0, half: new Vector3(1, 1, 1) };
  }

  private dropWindow(w: Window): void {
    w.maskEntity.dispose();
    w.plug.removeFromParent();
    w.sdf?.removeFromParent();
    this.editDirty = true;
  }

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
