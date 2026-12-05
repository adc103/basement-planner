import {
  BufferAttribute,
  BufferGeometry,
  createSystem,
  DoubleSide,
  Group,
  LineBasicMaterial,
  LineSegments,
  Mesh,
  MeshBasicMaterial,
  Pressed,
  Quaternion,
  UIKitMLAsset,
  Vector3,
  VisibilityState,
  XRPlane,
  type Entity,
  type UIKit,
} from '@iwsdk/core';
import { worldToPlan } from '../core/alignment.js';
import { wallEnds } from '../core/ops.js';
import { agreement, applyPose, captureObjectPose, dominantAxis, fitPose, goodFit, goodRoomFit, roomCorners, wallFaceTargets, type FitResult, type Pose2, type RoomFeatures } from '../core/scanFit.js';
import { debugLog } from '../app/debug-report.js';
import { globalAlignAsync } from './align-async.js';
import { roomState } from '../app/plan-space.js';
import { primaryAxis } from '../core/snapping.js';
import { INCH_M } from '../core/units.js';
import { appContext } from '../app/context.js';
import { AppState, Tool } from '../app-state-component.js';
import { surfaceProbe } from '../tools/surface-probe.js';
import { setPanelActive } from '../ui/panel-active.js';
import { captureService, type LoadedCapture } from './capture-service.js';
import { segmentPoints, spaceSetupSegments } from './room-walls.js';

/** Frames a press must be held (and not land on a panel) before it drags the scan. */
const HOLD_FRAMES = 3;
/** Live wall points kept for fitting, and their spacing (meters). */
const MAX_SAMPLES = 6000;
const SAMPLE_CELL = 0.04;

/**
 * Shows an imported scan in the room and lines it up.
 *
 * The scan is drawn as a faint ghost with a bright line where its walls are
 * at 1.2 m, so it is easy to see against the real walls. Its pose is kept
 * relative to the plan, so it follows the plan's anchor between sessions.
 *
 * The Scan tool (Plan group, shown once a capture is imported):
 * - First use places it ahead of you, floor on the floor, walls turned to run
 *   with the plan.
 * - Drag (hold and move) slides it; Turn 90 / -1 / +1 turn it in place.
 * - While the tool is on, the dot gathers points on the real walls you look
 *   at. Fit to walls snaps the scan onto those and any traced real walls,
 *   and only accepts a good match.
 */
export class ScanSystem extends createSystem({
  app: { required: [AppState] },
  pressed: { required: [Pressed] },
  planes: { required: [XRPlane] },
}) {
  private root!: Group;
  private ghost = new MeshBasicMaterial({ color: 0x7dd3fc, transparent: true, opacity: 0.12, depthWrite: false, side: DoubleSide });
  private slice!: LineSegments;
  /** The same wall line on the floor, shown while lining up: easy to hold against the base of the real walls. */
  private floorLine!: LineSegments;
  private wallMesh: Mesh | null = null;
  private shown: LoadedCapture | null = null;
  private panel: Entity | undefined;
  private doc: UIKitMLAsset | undefined;
  private panelOn = false;
  private wallSegs: number[][] = [];
  private samples = new Float32Array(MAX_SAMPLES * 4);
  private sampleCount = 0;
  private sampleKeys = new Set<number>();
  private held = 0;
  private drag: { start: { x: number; y: number }; pose: Pose2 } | null = null;
  private head = new Vector3();
  private quat = new Quaternion();
  private tmp = new Vector3();
  private dir = new Vector3();
  private lastPoseText = '';

  init(): void {
    this.root = new Group();
    this.root.name = 'Scan';
    this.root.visible = false;
    this.world.createTransformEntity(this.root);
    this.slice = new LineSegments(new BufferGeometry(), new LineBasicMaterial({ color: 0x22d3ee, transparent: true, opacity: 0.95, depthTest: false }));
    this.slice.renderOrder = 18;
    this.slice.frustumCulled = false;
    this.floorLine = new LineSegments(new BufferGeometry(), new LineBasicMaterial({ color: 0x22d3ee, transparent: true, opacity: 0.95, depthTest: false }));
    this.floorLine.renderOrder = 18;
    this.floorLine.frustumCulled = false;
    this.floorLine.visible = false;

    this.panel = this.world.getSceneEntity('scan-panel');
    this.doc = this.world.getSceneObject<UIKitMLAsset>('scan-panel');
    setPanelActive(this.panel, false);
    const on = (id: string, fn: () => void) => {
      const el = this.doc?.getElementById(id);
      if (el) el.name = id;
      el?.addEventListener('click', fn);
      this.cleanupFuncs.push(() => el?.removeEventListener('click', fn));
    };
    on('scan-turn90', () => this.turn(Math.PI / 2));
    on('scan-left', () => this.turn(-Math.PI / 180));
    on('scan-right', () => this.turn(Math.PI / 180));
    on('scan-fit', () => this.fit());
    on('scan-next', () => this.nextFit());
    on('scan-confirm', () => this.confirm());
    on('scan-photo', () =>
      this.withApp((app) => {
        const on = !app.getValue(AppState, 'splatPhoto');
        app.setValue(AppState, 'splatPhoto', on);
        if (on) app.setValue(AppState, 'scanShown', true);
        if (on && !captureService.current?.meta.hasSplat) this.say('This capture has no photo scan (.spz), so there is nothing to show.');
        else if (on) this.say('Photo check: the scan as a photo over the room. If they line up, the fit is right.');
      }),
    );
    on('scan-show', () =>
      this.withApp((app) => {
        const shown = !(app.getValue(AppState, 'scanShown') ?? true);
        app.setValue(AppState, 'scanShown', shown);
        if (!shown) app.setValue(AppState, 'splatPhoto', false);
        this.say(shown ? 'Scan shown.' : 'Scan hidden. It stays lined up; Show scan brings it back.');
      }),
    );
    on('scan-done', () =>
      this.withApp((app) => {
        app.setValue(AppState, 'tool', Tool.None);
        app.setValue(AppState, 'splatPhoto', false);
        // Done closes a preview you didn't keep: say where that leaves the scan.
        const pending = !!captureService.candidate;
        const placed = !!captureService.current?.meta.pose;
        if (pending) {
          captureService.candidate = null;
          this.clearFits();
        }
        this.say(
          !pending
            ? placed
              ? 'Scan placed. It stays lined up with the plan from now on.'
              : 'The scan is not placed yet: Align scan to room when you want to line it up.'
            : placed
              ? 'Preview closed without keeping it: the scan is back where it was.'
              : 'Preview closed without keeping it: the scan is still not placed.',
        );
      }),
    );
    this.cleanupFuncs.push(captureService.subscribe(() => (this.shown = null)));
  }

  private wasAligning = false;

  update(): void {
    const app = this.queries.app.entities.values().next().value;
    if (!app) return;
    const capture = captureService.current;
    const tool = app.getValue(AppState, 'tool');
    const inXR = this.world.visibilityState.peek() !== VisibilityState.NonImmersive;
    const aligning = tool === Tool.Scan && inXR && !!capture;

    if (tool === Tool.Scan && !capture) {
      app.setValue(AppState, 'tool', Tool.None);
      this.say('Import a capture on the page first (Import capture).');
    }
    if (capture !== this.shown) this.attach(capture);
    if (app.getValue(AppState, 'roomWallsRequested')) {
      app.setValue(AppState, 'roomWallsRequested', false);
      this.roomTargets();
      app.setValue(AppState, 'roomWalls', JSON.stringify(this.wallSegs.map((s) => s.map((v) => Math.round(v * 1000) / 1000))));
    }
    // A new scan, not placed yet: show it somewhere to start from (not accepted).
    if (aligning && capture && !captureService.shownPose()) captureService.setCandidate(this.firstPose(capture));
    // As soon as there is a scan and a Space Setup room, propose where it fits
    // (in AR, until you accept a placement). Again if the room changes.
    if (inXR && capture && !capture.meta.pose && !this.searching) {
      const key = `${capture.meta.importedAt}:${this.queries.planes.entities.size}`;
      if (key !== this.proposedFor && this.roomTargets()) {
        this.proposedFor = key;
        void this.propose(false);
      }
    }
    const cand = captureService.candidate;
    app.setValue(AppState, 'scanFit', !capture ? 'none' : this.searching ? 'searching' : this.fitState === 'proposed' && cand ? 'proposed' : capture.meta.pose ? 'confirmed' : this.fitState);
    const fmt = (p: Pose2 | null | undefined) => (p ? `${((p.yaw * 180) / Math.PI).toFixed(2)},${p.x.toFixed(3)},${p.y.toFixed(3)}` : '');
    app.setValue(AppState, 'scanCandidate', fmt(cand?.pose));
    app.setValue(AppState, 'scanFits', this.fits.length);

    // Opening the scan tool shows the scan; after that Hide scan is obeyed, in the tool and out of it.
    if (aligning && !this.wasAligning) {
      app.setValue(AppState, 'scanShown', true);
      // A fit proposed before you opened the tool: say it again (the tool's own hint went over it).
      if (this.fitState === 'proposed' && captureService.candidate) this.showFit(!!capture?.meta.hasSplat);
    }
    this.wasAligning = aligning;
    // Lining up: a stronger ghost and the wall line on the floor too.
    this.ghost.opacity = aligning ? 0.22 : 0.12;
    this.floorLine.visible = aligning;
    // Lining up shows the candidate; everywhere else, the accepted placement.
    const pose = (aligning ? captureService.shownPose() : capture?.meta.pose) ?? null;
    this.root.visible = !!capture && !!pose && inXR && roomState.ready && (app.getValue(AppState, 'scanShown') ?? true);
    if (app.getValue(AppState, 'scanDrawn') !== this.root.visible) app.setValue(AppState, 'scanDrawn', this.root.visible);
    if (capture && pose) {
      const o = captureObjectPose(appContext().transform, pose, capture.meta.analysis.floorY);
      this.root.position.set(o.x, o.y, o.z);
      this.root.rotation.set(0, o.rotY, 0);
    }

    // Photo check compares the photo with the real room: the ghost mesh would only clutter it.
    if (this.wallMesh) this.wallMesh.visible = !app.getValue(AppState, 'splatPhoto');
    this.setPanel(aligning);
    if (aligning) {
      this.gather();
      this.dragStep();
      const shown = app.getValue(AppState, 'scanShown') ?? true;
      this.doc?.getElementById<UIKit.Text>('scan-show-label')?.setProperties({ text: shown ? 'Hide scan' : 'Show scan' });
      this.doc?.getElementById<UIKit.Text>('scan-photo-label')?.setProperties({ text: app.getValue(AppState, 'splatPhoto') ? 'Photo check: on' : 'Photo check' });
      // Any placement being considered can be accepted.
      const offer = !!captureService.candidate;
      if (offer !== this.offeringAccept) {
        this.offeringAccept = offer;
        this.doc?.getElementById('scan-confirm')?.setProperties({ display: offer ? 'flex' : 'none' });
      }
      // Photo check needs the photo scan (.spz); hide it for a mesh-only capture.
      this.doc?.getElementById('scan-photo')?.setProperties({ display: captureService.current?.meta.hasSplat ? 'flex' : 'none' });
    } else {
      this.drag = null;
      this.held = 0;
      // Photo check belongs to lining up; leaving the tool any way turns it off.
      if (app.getValue(AppState, 'splatPhoto')) app.setValue(AppState, 'splatPhoto', false);
    }
    app.setValue(AppState, 'scanSamples', this.sampleCount);
    // The accepted placement (a candidate shows in scanCandidate).
    const accepted = capture?.meta.pose;
    const text = accepted ? `${((accepted.yaw * 180) / Math.PI).toFixed(2)},${accepted.x.toFixed(3)},${accepted.y.toFixed(3)}` : '';
    if (text !== this.lastPoseText) {
      this.lastPoseText = text;
      app.setValue(AppState, 'scanPose', text);
    }
  }

  // --- Showing ---------------------------------------------------------------

  private attach(capture: LoadedCapture | null): void {
    this.shown = capture;
    for (const child of [...this.root.children]) child.removeFromParent();
    this.sampleCount = 0;
    this.sampleKeys.clear();
    if (!capture) return;
    // Walls only, faint: the whole scan (furniture, ceiling) would smear over the room.
    const geo = new BufferGeometry().setAttribute('position', new BufferAttribute(capture.walls, 3));
    this.wallMesh?.geometry.dispose();
    this.wallMesh = new Mesh(geo, this.ghost);
    this.wallMesh.frustumCulled = false;
    this.wallMesh.renderOrder = -12;
    this.root.add(this.wallMesh);
    // The wall line: a short dash along each slice point, 1.2 m above the scan's floor.
    const s = capture.analysis.wallSlice;
    const y = capture.meta.analysis.floorY + 1.2;
    const pts = new Float32Array((s.length / 4) * 6);
    for (let i = 0; i < s.length / 4; i++) {
      const x = s[i * 4];
      const z = s[i * 4 + 1];
      const tx = -s[i * 4 + 3] * 0.03;
      const tz = s[i * 4 + 2] * 0.03;
      pts.set([x - tx, y, z - tz, x + tx, y, z + tz], i * 6);
    }
    this.slice.geometry.dispose();
    this.slice.geometry = new BufferGeometry().setAttribute('position', new BufferAttribute(pts, 3));
    this.root.add(this.slice);
    const low = pts.slice();
    const floorY = capture.meta.analysis.floorY + 0.02;
    for (let i = 1; i < low.length; i += 3) low[i] = floorY;
    this.floorLine.geometry.dispose();
    this.floorLine.geometry = new BufferGeometry().setAttribute('position', new BufferAttribute(low, 3));
    this.root.add(this.floorLine);
  }

  /**
   * First placement: the scan's walls turned to run with the plan's walls,
   * its middle a couple of meters ahead of you, floor on the floor.
   */
  private firstPose(capture: LoadedCapture): Pose2 {
    const plan = appContext().session.store.plan;
    const a = capture.meta.analysis;
    const axis = primaryAxis(plan);
    // Capture wall directions turn by yaw in the plan: pick the smallest turn that lines them up.
    let yaw = axis - a.wallYaw;
    yaw -= Math.round(yaw / (Math.PI / 2)) * (Math.PI / 2);
    const center = { x: (a.min[0] + a.max[0]) / 2, z: (a.min[2] + a.max[2]) / 2 };
    this.player.head.getWorldPosition(this.head);
    this.player.head.getWorldQuaternion(this.quat);
    this.dir.set(0, 0, -1).applyQuaternion(this.quat);
    const ahead = { x: this.head.x + this.dir.x * 2, z: this.head.z + this.dir.z * 2 };
    const target = this.toPlanM(ahead.x, ahead.z);
    const [cx, cy] = applyPose({ yaw, x: 0, y: 0 }, center.x, center.z);
    return { yaw, x: target.x - cx, y: target.y - cy };
  }

  // --- Aligning --------------------------------------------------------------

  private setPanel(on: boolean): void {
    if (on === this.panelOn) return;
    this.panelOn = on;
    setPanelActive(this.panel, on);
    if (!on || !this.panel?.object3D) return;
    this.player.head.getWorldPosition(this.head);
    this.player.head.getWorldQuaternion(this.quat);
    this.tmp.set(0.3, -0.2, -0.7).applyQuaternion(this.quat);
    const obj = this.panel.object3D;
    obj.position.copy(this.head).add(this.tmp);
    obj.lookAt(this.head);
  }

  /** Keep points on real walls the dot passes over (spaced, capped). */
  private gather(): void {
    if (!surfaceProbe.hit || Math.abs(surfaceProbe.n.y) > 0.3) return;
    const p = surfaceProbe.p;
    if (p.y < 0.3 || p.y > 2.2 || this.sampleCount >= MAX_SAMPLES) return;
    const q = this.toPlanM(p.x, p.z);
    const k = Math.floor(q.x / SAMPLE_CELL) * 73856093 + Math.floor(q.y / SAMPLE_CELL) * 19349663;
    if (this.sampleKeys.has(k)) return;
    this.sampleKeys.add(k);
    const t = appContext().transform;
    const c = Math.cos(t.theta);
    const s = Math.sin(t.theta);
    const n = surfaceProbe.n;
    const nl = Math.hypot(n.x, n.z) || 1;
    this.samples.set([q.x, q.y, (c * n.x + s * n.z) / nl, (-s * n.x + c * n.z) / nl], this.sampleCount * 4);
    this.sampleCount++;
  }

  /** Hold and move (not on a panel) slides the scan, following the hand at the grab distance. */
  private dragStep(): void {
    const sel = this.input.xr.getSelectState('right');
    const capture = captureService.current;
    const shown = captureService.shownPose();
    if (!capture || !shown) return;
    if (sel.start) this.held = 0;
    if (!sel.active) {
      if (this.drag) this.say('Moved. Turn it, or Fit to walls when it is close.');
      this.drag = null;
      this.held = 0;
      return;
    }
    if (this.queries.pressed.entities.size > 0) {
      this.held = -1000; // this press is on a panel
      return;
    }
    this.held++;
    const ray = this.player.raySpaces.right;
    ray.getWorldPosition(this.tmp);
    ray.getWorldQuaternion(this.quat);
    this.dir.set(0, 0, -1).applyQuaternion(this.quat);
    // The scan lies on the floor, so it follows the spot on the floor you point at
    // (like dragging a rug), 1:1 wherever you aim.
    const spot = this.floorSpot();
    if (!spot) return;
    if (!this.drag && this.held >= HOLD_FRAMES) {
      this.drag = { start: spot, pose: { ...shown } };
      this.clearFits();
    }
    if (this.drag) {
      // Placed by hand: that's yours (no more automatic proposals over it).
      const pose = { ...this.drag.pose, x: this.drag.pose.x + spot.x - this.drag.start.x, y: this.drag.pose.y + spot.y - this.drag.start.y };
      captureService.setPose(pose);
    }
  }

  /** Where the ray meets the floor (plan meters), if it points down at it within 15 m. */
  private floorSpot(): { x: number; y: number } | null {
    if (this.dir.y > -0.03) return null;
    const t = this.tmp.y / -this.dir.y;
    if (t > 15) return null;
    return this.toPlanM(this.tmp.x + this.dir.x * t, this.tmp.z + this.dir.z * t);
  }

  /** Turn the scan in place (about its middle). */
  /** Moving the scan by hand: the Auto-align choices no longer apply. */
  private clearFits(): void {
    this.fitState = 'none';
    this.doc?.getElementById('scan-confirm')?.setProperties({ display: 'none' });
    if (!this.fits.length) return;
    this.fits = [];
    this.doc?.getElementById('scan-next')?.setProperties({ display: 'none' });
  }

  private turn(by: number): void {
    this.clearFits();
    const capture = captureService.current;
    const pose = captureService.shownPose();
    if (!capture || !pose) return;
    const a = capture.meta.analysis;
    const cx = (a.min[0] + a.max[0]) / 2;
    const cz = (a.min[2] + a.max[2]) / 2;
    const [px, py] = applyPose(pose, cx, cz);
    const yaw = pose.yaw + by;
    const [rx, ry] = applyPose({ yaw, x: 0, y: 0 }, cx, cz);
    captureService.setPose({ yaw, x: px - rx, y: py - ry });
  }

  /**
   * Auto-align: with Space Setup walls, search the whole room for where the
   * scan fits (any position, any quarter turn), then fine-fit. Without them,
   * fine-fit onto traced walls and points seen while looking around.
   */
  private fit(): void {
    // Space Setup's room first; if it doesn't match (a different or partial
    // Space Setup), what you traced and looked at.
    if (this.roomTargets()) void this.propose(true).then((ok) => ok || this.fitNearby());
    else this.fitNearby();
  }

  private searching = false;
  private offeringAccept = false;
  private proposedFor = '';
  private fitState: 'none' | 'proposed' | 'nofit' = 'none';

  /**
   * Search the whole Space Setup room for where the scan fits (any position,
   * any quarter turn), off the main thread, and show the best plausible fit
   * for you to keep (Use this fit) or step past (Other fit). Where walls alone
   * fit several ways, the room's corners and doorways decide, then where the
   * scan sits now. `pressed`: Auto-align was pressed (say so when nothing fits).
   * True when it showed a fit.
   */
  private async propose(pressed: boolean): Promise<boolean> {
    const capture = captureService.current;
    const room = this.roomTargets();
    if (!capture || !room || this.searching) return false;
    this.searching = true;
    const slice = capture.analysis.wallSlice;
    const near = captureService.shownPose() ?? this.firstPose(capture);
    const { result: r, ms } = await globalAlignAsync(slice, room, { sourceYaw: dominantAxis(slice), near, features: this.roomFeatures() });
    this.searching = false;
    debugLog.live.scanAlign = `whole-room search ${Math.round(ms)} ms${r ? `, ${1 + (r.alternatives?.length ?? 0)} fits, best ${Math.round(Math.max(r.matched, r.covered ?? 0) * 100)}%` : ', no fit'}`;
    console.info(`[scan] ${debugLog.live.scanAlign}`);
    // The capture changed, or you placed it by hand, while it searched: leave it.
    if (captureService.current !== capture || (!pressed && capture.meta.pose)) return false;
    // Pressed: only a strong match (or a weaker one near where you put it), else
    // fall back to fitting what you traced and looked at. Automatic: the best
    // plausible fit, shown as a proposal for you to check.
    const ok = r && (pressed ? goodRoomFit(r, near) : plausible(r));
    if (!r || !ok) {
      this.fitState = 'nofit';
      if (!pressed && this.tool() === Tool.Scan) this.say('Could not find where the scan fits your Space Setup room. Drag it roughly onto the room, then Auto-align.');
      return false;
    }
    this.fits = [r, ...(r.alternatives ?? [])].filter(plausible);
    this.fitIndex = 0;
    this.fitState = 'proposed';
    this.withApp((app) => app.setValue(AppState, 'scanShown', true));
    this.showFit(capture.meta.hasSplat);
    return true;
  }

  private tool(): string {
    let t = '';
    this.withApp((app) => (t = app.getValue(AppState, 'tool') as string));
    return t;
  }

  /** Use this fit: the candidate becomes the placement (saved, restored next time, used by cut-outs). */
  private confirm(): void {
    if (!captureService.acceptCandidate()) return;
    this.fitState = 'none';
    this.doc?.getElementById('scan-confirm')?.setProperties({ display: 'none' });
    this.say('Fit kept. The scan stays here, also next time you open the plan.');
  }

  /** Space Setup's corners and doorways (plan meters), to tell look-alike fits apart. */
  private roomFeatures(): RoomFeatures {
    const segs = spaceSetupSegments(this.queries.planes.entities);
    const walls = segs.filter((w) => w.label === 'wall');
    return { corners: roomCorners(walls), doors: segs.filter((w) => w.label === 'door').map((d) => ({ a: d.a, b: d.b })) };
  }

  /** Candidate placements from the last Auto-align, and which one is shown. */
  private fits: FitResult[] = [];
  private fitIndex = 0;

  private nextFit(): void {
    const capture = captureService.current;
    if (!capture || this.fits.length < 2) return;
    this.fitIndex = (this.fitIndex + 1) % this.fits.length;
    this.showFit(capture.meta.hasSplat);
  }

  private showFit(hasSplat: boolean): void {
    const r = this.fits[this.fitIndex];
    if (!r) return;
    // A candidate until you accept it: the accepted placement (and cut-outs) stay as they were.
    captureService.setCandidate(r.pose, { rms: r.rms, matched: r.matched });
    this.fitState = 'proposed';
    this.doc?.getElementById('scan-confirm')?.setProperties({ display: 'flex' });
    const within = r.rms < 0.005 ? 'within half a centimeter' : `within ${(r.rms * 100).toFixed(1)} cm`;
    const room = Math.round(Math.max(r.covered ?? 0, r.matched) * 100);
    const many = this.fits.length > 1;
    this.doc?.getElementById('scan-next')?.setProperties({ display: many ? 'flex' : 'none' });
    this.doc?.getElementById<UIKit.Text>('scan-next-label')?.setProperties({ text: `Other fit (${this.fitIndex + 1} of ${this.fits.length})` });
    const check = hasSplat ? 'Photo check, then Use this fit.' : 'Check it sits on the real walls, then Use this fit (Align scan).';
    const why = r.features?.doors ? ' Its doorway matches.' : '';
    this.say(
      many
        ? `Proposed: fits your Space Setup room ${this.fits.length} ways (${room}%, ${within}). This is fit ${this.fitIndex + 1}; Other fit shows the next.${why} ${check}`
        : `Proposed: ${room}% of your Space Setup room's walls match, ${within}.${why} ${check}`,
    );
  }

  /**
   * Space Setup's walls as fit targets (x, y, nx, ny in plan meters, both
   * faces), or null when there are fewer than two.
   */
  private roomTargets(): Float32Array | null {
    const walls = spaceSetupSegments(this.queries.planes.entities).filter((w) => w.label === 'wall');
    this.wallSegs = walls.map((w) => [w.a.x, w.a.y, w.b.x, w.b.y]);
    return walls.length >= 2 ? segmentPoints(walls) : null;
  }

  /** Snap onto traced real walls and the points seen on real walls; keep only a good match. */
  private fitNearby(): void {
    this.clearFits();
    const capture = captureService.current;
    const pose = captureService.shownPose();
    if (!capture || !pose) return;
    const plan = appContext().session.store.plan;
    const traced = plan.walls
      .filter((w) => w.kind === 'existing' && !w.demolish)
      .map((w) => ({ ...wallEnds(plan, w), thickness: w.thickness }));
    const faces = wallFaceTargets(traced);
    const targets = new Float32Array(faces.length + this.sampleCount * 4);
    targets.set(faces);
    targets.set(this.samples.subarray(0, this.sampleCount * 4), faces.length);
    if (targets.length / 4 < 40)
      return this.say('Nothing to fit to yet. Look around at the real walls for a few seconds (the dot marks what it sees), or trace some walls.');
    const r = fitPose(capture.analysis.wallSlice, targets, pose);
    // A traced wall's far face is never in the scan: count half its points as explainable.
    const explainable = this.sampleCount + faces.length / 8;
    const agree = agreement(r, explainable);
    if (!goodFit(r, explainable)) {
      if (r.pairs < 60)
        return this.say('Could not fit it: too few of the points seen are near the scan. Slide or turn it closer to the real walls, or look at more walls, and try again.');
      return this.say(`Could not fit it: only ${Math.round(agree * 100)}% of what was seen agrees with the scan. Check its turn (Turn 90) and try again.`);
    }
    // Shown for you to accept, like any proposal: the placement in use (and cut-outs) stays until Use this fit.
    captureService.setCandidate(r.pose, { rms: r.rms, matched: agree });
    const within = r.rms < 0.005 ? 'half a centimeter' : `${(r.rms * 100).toFixed(1)} cm`;
    this.say(`Fitted: its walls line up within ${within}; ${Math.round(agree * 100)}% of what was seen agrees with it. Use this fit to keep it.`);
  }

  private toPlanM(x: number, z: number): { x: number; y: number } {
    const p = worldToPlan(appContext().transform, { x, z });
    return { x: p.x * INCH_M, y: p.y * INCH_M };
  }

  private withApp(fn: (app: Entity) => void): void {
    const app = this.queries.app.entities.values().next().value;
    if (app) fn(app);
  }

  private say(message: string): void {
    this.withApp((app) => app.setValue(AppState, 'message', message));
  }
}

/** Worth showing as a proposal: closely fitted, and a good share of either the scan or the room agrees. */
function plausible(r: FitResult): boolean {
  return r.pairs >= 60 && r.rms < 0.05 && Math.max(r.matched, r.covered ?? 0) >= 0.35;
}
