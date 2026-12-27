import { say } from '../app/say.js';
import { boxAxes, fuseScene, type ScanBox } from '../core/scene-fusion.js';
import { fixtureCategory } from '../core/roomScan.js';
import {
  BufferAttribute,
  BufferGeometry,
  createSystem,
  Group,
  LineBasicMaterial,
  LineSegments,
  Vector3,
  VisibilityState,
  XRMesh,
  XRPlane,
  type Entity,
} from '@iwsdk/core';
import { debugLog } from '../app/debug-report.js';
import { appContext } from '../app/context.js';
import { AppState } from '../app-state-component.js';
import { worldToPlan } from '../core/alignment.js';
import type { ScanPlane } from '../core/roomScan.js';
import { wallsFromScan } from '../core/roomScan.js';
import { mToIn } from '../core/units.js';
import { isWallArtLabel, type ScanItem } from '../core/wallItems.js';

/** Quest hands over its saved room in the first seconds of a session; after this, "no room". */
const LOOK_S = 3;
/** Planes arrive in bursts: wait this long after the last change before showing them. */
const SETTLE_S = 0.8;
/** Re-read the room this often even with no change seen (meshes can update in place), seconds. */
const REREAD_S = 2;
/** For tests and the perf probe: how many times the preview rebuilt the room. */
export const spaceSetupWork = { reconstructions: 0 };
/** Give up waiting for a room scan to come back after this long, seconds. */
const SCAN_WAIT_S = 180;

type RawPlane = { planeSpace?: XRSpace; semanticLabel?: string; polygon?: DOMPointReadOnly[] };

/**
 * Test hook mirrors: hidden (AppState.spaceSetupHidden) behaves as if Space
 * Setup had no room; extraArt (AppState.wallArtTest) adds labelled boxes as
 * if they had arrived as meshes (world meters).
 */
export const spaceSetupView = {
  hidden: false,
  extraArt: [] as Array<{ label: string; corners: Vector3[] }>,
  extraArtJson: '',
};

const v = new Vector3();

function rawPlane(entity: Entity): RawPlane | undefined {
  return (entity.getValue(XRPlane, '_plane' as never) ?? entity.getValue(XRPlane, 'plane' as never)) as unknown as
    RawPlane | undefined;
}

/** Copy physical planes while the shutter XRFrame is active. Do not mix
 * scene and XR coordinates if only part of the room is tracked. */
export function shutterPlanes(entities: Iterable<Entity>, frame: XRFrame, ref: XRReferenceSpace) {
  if (spaceSetupView.hidden) return { planes: [], source: 'scan hidden' };
  const planes: ScanPlane[] = [];
  let tracked = 0;
  const snapshot = Array.from(entities);
  for (const entity of snapshot) {
    const raw = rawPlane(entity);
    if (!raw?.planeSpace || !raw.polygon || raw.polygon.length < 3) continue;
    tracked++;
    try {
      const pose = frame.getPose(raw.planeSpace, ref);
      if (!pose || pose.emulatedPosition) continue;
      const m = pose.transform.matrix;
      const points = raw.polygon.map(({ x, y, z }) => ({
        x: m[0]*x + m[4]*y + m[8]*z + m[12],
        y: m[1]*x + m[5]*y + m[9]*z + m[13],
        z: m[2]*x + m[6]*y + m[10]*z + m[14],
      }));
      planes.push({ label: (raw.semanticLabel ?? '').toLowerCase(), points });
    } catch { /* A removed plane may no longer have a pose. */ }
  }
  if (tracked) return { planes, source: 'XR shutter '+planes.length+'/'+tracked };
  return { planes: collectPlanes(snapshot), source: 'scene at shutter' };
}

/** Space Setup's planes in world meters, with their raw labels (lower case). */
export function collectPlanes(entities: Iterable<Entity>): ScanPlane[] {
  if (spaceSetupView.hidden) return [];
  const planes: ScanPlane[] = [];
  for (const entity of entities) {
    const raw = rawPlane(entity);
    const obj = entity.object3D;
    if (!raw?.polygon || !obj) continue;
    obj.updateMatrixWorld(true);
    const points = raw.polygon.map((p) => {
      v.set(p.x, p.y, p.z).applyMatrix4(obj.matrixWorld);
      return { x: v.x, y: v.y, z: v.z };
    });
    const label = (raw.semanticLabel ?? '').toLowerCase();
    // Quest / IWSDK wall planes face into the room along local -Y.
    const n = label === 'wall' ? v.set(0, -1, 0).transformDirection(obj.matrixWorld) : undefined;
    planes.push({ label, points, ...(n ? { normal: { x: n.x, y: n.y, z: n.z } } : {}) });
  }
  return planes;
}

/** Wall art (pictures) as world boxes: from planes so labelled and from labelled meshes' bounds. */
export function collectWallArt(
  planes: ScanPlane[],
  meshes: Iterable<Entity>,
): Array<{ label: string; corners: Vector3[] }> {
  const out: Array<{ label: string; corners: Vector3[] }> = [];
  for (const p of planes)
    if (isWallArtLabel(p.label))
      out.push({ label: 'wall art', corners: p.points.map((q) => new Vector3(q.x, q.y, q.z)) });
  if (spaceSetupView.hidden) return out;
  for (const a of spaceSetupView.extraArt)
    if (isWallArtLabel(a.label)) out.push({ label: 'wall art', corners: a.corners });
  for (const m of meshes) {
    const label = String(m.getValue(XRMesh, 'semanticLabel') ?? '');
    const obj = m.object3D;
    if (!isWallArtLabel(label) || !obj) continue;
    const lo = m.getVectorView(XRMesh, 'min');
    const hi = m.getVectorView(XRMesh, 'max');
    obj.updateMatrixWorld(true);
    const corners: Vector3[] = [];
    for (const x of [lo[0]!, hi[0]!])
      for (const y of [lo[1]!, hi[1]!])
        for (const z of [lo[2]!, hi[2]!]) corners.push(new Vector3(x, y, z).applyMatrix4(obj.matrixWorld));
    out.push({ label: 'wall art', corners });
  }
  return out;
}

/** Convert local mesh bounds once per import or assistant turn. Exclude room geometry. */
export function collectBoxes(meshes:Iterable<Entity>): ScanBox[] {
  const boxes:ScanBox[]=[];
  if (spaceSetupView.hidden) return boxes;
  for (const mesh of meshes) {
    const object=mesh.object3D;
    const raw=String(mesh.getValue(XRMesh,'semanticLabel')??'').trim().toLowerCase();
    const label=fixtureCategory(raw);
    if (!object || label==='wall art' || (!label && raw && raw!=='object')) continue;
    if (!label && !mesh.getValue(XRMesh,'isBounded3D')) continue;
    const lo=mesh.getVectorView(XRMesh,'min'),hi=mesh.getVectorView(XRMesh,'max');
    if (![0,1,2].every(i=>Number.isFinite(hi[i]+lo[i]) && hi[i]>lo[i])) continue;
    object.updateWorldMatrix(true,false);
    const m=object.matrixWorld;
    const [w,d,h]=boxAxes(m.elements);
    const face=(level:number)=>[[0,0],[1,0],[1,1],[0,1]].map(([x,y])=>{
      const p=[0,0,0];
      p[w]=x?hi[w]:lo[w];
      p[d]=y?hi[d]:lo[d];
      p[h]=level;
      return new Vector3().fromArray(p).applyMatrix4(m);
    });
    const up=m.elements[4*h+1]>0;
    boxes.push({label:label??'',top:face(up?hi[h]:lo[h]),bottom:face(up?lo[h]:hi[h])});
  }
  return boxes;
}

/** Recognized objects' bounds in plan inches. */
export function scanFixtureItems(planes: ScanPlane[], meshes: Iterable<Entity>, floorY: number): ScanItem[] {
  const t = appContext().transform;
  const entities=Array.from(meshes);
  const items = collectWallArt(planes, entities);
  // Preserve existing tilted and wall-mounted fixtures. Only fill missing labels.
  const boxes=collectBoxes(entities);
  const inferred=fuseScene(planes,boxes);
  for (const box of inferred) if (box.inferred)
    items.push({label:box.label,corners:[...box.top,...box.bottom].map(p=>new Vector3(p.x,p.y,p.z))});
  for (const plane of planes) {
    const label = fixtureCategory(plane.label);
    if (label && label !== 'wall art')
      items.push({ label, corners: plane.points.map((p) => new Vector3(p.x, p.y, p.z)) });
  }
  if (!spaceSetupView.hidden)
    for (const item of spaceSetupView.extraArt) {
      const label = fixtureCategory(item.label);
      if (label && label !== 'wall art') items.push({ ...item, label });
    }
  for (const box of boxes) if (box.label)
    items.push({label:box.label,corners:[...box.top,...box.bottom].map(p=>new Vector3(p.x,p.y,p.z))});
  return items.map(({ label, corners }) => ({
    label,
    corners: corners.map((c) => ({ p: worldToPlan(t, c), z: mToIn(c.y - floorY) })),
  }));
}

/** "wall×4  door frame×1" from raw labels, for the debug report. */
function tally(labels: string[]): string {
  const n = new Map<string, number>();
  for (const l of labels) n.set(l || '(none)', (n.get(l || '(none)') ?? 0) + 1);
  return (
    [...n]
      .sort((a, b) => b[1] - a[1])
      .map(([l, k]) => `${l}×${k}`)
      .join(' ') || 'none'
  );
}

const COLOURS: Record<string, number> = { wall: 0xffffff, door: 0x3ddc84, window: 0x4aa8ff, art: 0xffd400 };

function kindOf(label: string): keyof typeof COLOURS | null {
  if (label === 'wall') return 'wall';
  if (label.startsWith('door')) return 'door';
  if (label.startsWith('window')) return 'window';
  if (isWallArtLabel(label)) return 'art';
  return null;
}

/**
 * Space Setup as the way a room gets in: when you enter AR with no real walls
 * yet, look for the room Quest saved. If it has one, show its walls, doors,
 * windows and pictures as lines in the room and offer Use this room (the
 * start card); if not, offer Scan room, which opens Quest's own room scan
 * (XRSession.initiateRoomCapture, once a session), then show what comes back.
 * Also reports the raw plane and mesh labels in the debug report.
 */
export class SpaceSetupSystem extends createSystem({
  app: { required: [AppState] },
  planes: { required: [XRPlane] },
  meshes: { required: [XRMesh] },
}) {
  private elapsed = 0;
  private inXR = false;
  private startedAt = 0;
  private changedAt = 0;
  private scanStartedAt = 0;
  private scanTried = false;
  private preview = new Group();
  private previewKey = '';
  private reported = '';
  private seenKey = '';
  private rereadAt = 0;
  private planesCache: ScanPlane[] = [];
  private described = false;
  private planesSig = '';
  private reportAt = 0;
  private mat: Record<string, LineBasicMaterial> = {};

  init(): void {
    this.preview.name = 'SpaceSetupPreview';
    this.preview.visible = false;
    this.world.createTransformEntity(this.preview);
    for (const [k, c] of Object.entries(COLOURS)) this.mat[k] = new LineBasicMaterial({ color: c });
    const touch = () => {
      this.changedAt = this.elapsed;
    };
    this.cleanupFuncs.push(
      this.queries.planes.subscribe('qualify', touch),
      this.queries.planes.subscribe('disqualify', touch),
      this.queries.meshes.subscribe('qualify', touch),
      this.queries.meshes.subscribe('disqualify', touch),
    );
  }

  update(delta: number): void {
    this.elapsed += delta;
    const app = this.queries.app.entities.values().next().value;
    if (!app) return;
    const extra = String(app.getValue(AppState, 'wallArtTest') ?? '');
    if (extra !== spaceSetupView.extraArtJson) {
      spaceSetupView.extraArtJson = extra;
      try {
        const list = extra ? (JSON.parse(extra) as Array<{ label: string; corners: number[][] }>) : [];
        spaceSetupView.extraArt = list.map((a) => ({
          label: a.label,
          corners: a.corners.map(([x, y, z]) => new Vector3(x, y, z)),
        }));
      } catch {
        spaceSetupView.extraArt = [];
      }
    }
    const hidden = !!app.getValue(AppState, 'spaceSetupHidden');
    if (hidden !== spaceSetupView.hidden) {
      spaceSetupView.hidden = hidden;
      this.changedAt = this.elapsed;
    }
    const inXR = this.world.visibilityState.peek() !== VisibilityState.NonImmersive;
    if (inXR !== this.inXR) {
      this.inXR = inXR;
      this.enterOrLeave(app, inXR);
    }
    if (!inXR) return;
    app.setValue(AppState, 'roomScanAvailable', this.canScan(app));
    this.report();
    if (app.getValue(AppState, 'roomScanRequested')) {
      app.setValue(AppState, 'roomScanRequested', false);
      void this.scan(app);
    }

    const state = app.getValue(AppState, 'roomSetup') as string;
    const settled = this.elapsed - this.changedAt > SETTLE_S;
    if (state === 'looking' || state === 'none' || state === 'scanning' || state === 'failed' || state === 'found') {
      // Read the room again only when it changed (planes or meshes came or went,
      // a test hook) or every couple of seconds (meshes can change in place):
      // the reconstruction is too much to repeat every frame.
      const seen = `${this.changedAt}:${spaceSetupView.hidden}:${spaceSetupView.extraArtJson}:${state}`;
      if (seen !== this.seenKey || this.elapsed >= this.rereadAt) {
        this.seenKey = seen;
        this.rereadAt = this.elapsed + REREAD_S;
        this.planesCache = collectPlanes(this.queries.planes.entities);
        const art = collectWallArt(this.planesCache, this.queries.meshes.entities)
          .map((a) => a.corners.map((c) => `${c.x.toFixed(2)},${c.y.toFixed(2)},${c.z.toFixed(2)}`).join(';'))
          .join('|');
        const sig = `${state}|${art}|${this.planesCache.map((p) => `${p.label}:${p.normal?.x.toFixed(3)},${p.normal?.z.toFixed(3)}:${p.points.map((q) => `${q.x.toFixed(2)},${q.z.toFixed(2)}`).join(' ')}`).join('|')}`;
        if (sig !== this.planesSig) {
          this.planesSig = sig;
          this.described = false;
        }
      }
      const planes = this.planesCache;
      const walls = planes.filter((p) => p.label === 'wall').length;
      if (walls > 0 && settled) {
        if (!this.described) {
          this.described = true;
          this.describe(app, planes);
          if (!app.getValue(AppState, 'spaceSetupWalls')) {
            app.setValue(AppState, 'roomSetup', 'none');
          } else {
            app.setValue(AppState, 'roomSetup', 'found');
            this.drawPreview(planes);
          }
          spaceSetupWork.reconstructions++;
          console.info(`[space-setup] preview built (${spaceSetupWork.reconstructions})`);
        }
      } else if (walls === 0) {
        if (state === 'found') app.setValue(AppState, 'roomSetup', 'none');
        else if (state === 'looking' && this.elapsed - this.startedAt > LOOK_S)
          app.setValue(AppState, 'roomSetup', 'none');
        else if (state === 'scanning' && this.elapsed - this.scanStartedAt > SCAN_WAIT_S) {
          app.setValue(AppState, 'roomSetup', 'failed');
          say(app, 'No room came back from the scan.', 'error');
        }
      }
    }
    // Only while the start card offers it: picking a tool puts it away.
    this.preview.visible = app.getValue(AppState, 'roomSetup') === 'found' && app.getValue(AppState, 'tool') === 'none';
  }

  private enterOrLeave(app: Entity, inXR: boolean): void {
    this.preview.visible = false;
    if (!inXR) {
      app.setValue(AppState, 'roomSetup', 'off');
      return;
    }
    this.described = false;
    this.startedAt = this.elapsed;
    this.scanTried = false; // a new session may open the room scan again
    const plan = appContext().session.store.plan;
    const hasReal = plan.walls.some((w) => w.kind === 'existing');
    // With real walls already in the plan, Space Setup changes are offered by the importer instead.
    app.setValue(AppState, 'roomSetup', hasReal ? 'done' : 'looking');
  }

  private canScan(app: Entity): boolean {
    if (this.scanTried) return false;
    const session = this.world.renderer.xr.getSession() as
      (XRSession & { initiateRoomCapture?: () => Promise<void> }) | null;
    return typeof session?.initiateRoomCapture === 'function' || !!app.getValue(AppState, 'roomCaptureEmulated');
  }

  /** Open Quest's room scan. Allowed once per session; it may also be ignored (a room is already set up). */
  private async scan(app: Entity): Promise<void> {
    if (!this.canScan(app)) {
      app.setValue(AppState, 'roomSetup', 'failed');
      say(app, 'Quest can only open the room scan once per visit. Use Settings, Physical space, Space Setup.');
      return;
    }
    this.scanTried = true;
    this.scanStartedAt = this.elapsed;
    app.setValue(AppState, 'roomSetup', 'scanning');
    say(app, 'Scan your room: look around every wall, then come back here.');
    const session = this.world.renderer.xr.getSession() as
      (XRSession & { initiateRoomCapture?: () => Promise<void> }) | null;
    try {
      if (typeof session?.initiateRoomCapture === 'function') await session.initiateRoomCapture();
      else {
        // Emulated: the room "comes back" a moment later.
        await new Promise((r) => setTimeout(r, 1000));
        if (session !== this.world.renderer.xr.getSession() || app.getValue(AppState, 'roomSetup') !== 'scanning') return;
        app.setValue(AppState, 'spaceSetupHidden', false);
      }
      console.info('[space-setup] room scan returned');
      // Planes arrive (or don't) after this: update() watches for them.
    } catch (err) {
      if (session !== this.world.renderer.xr.getSession() || app.getValue(AppState, 'roomSetup') !== 'scanning') return;
      console.warn('[space-setup] room scan did not run', err);
      app.setValue(AppState, 'roomSetup', 'failed');
      say(app, 'The room scan did not open. Use Settings, Physical space, Space Setup, then come back.', 'error');
    }
  }

  private describe(app: Entity, planes: ScanPlane[]): void {
    const settings = appContext().session.store.plan.settings;
    const t = appContext().transform;
    const walls = wallsFromScan(
      planes,
      (w) => ({ p: worldToPlan(t, { x: w.x, z: w.z }), y: w.y }),
      settings.foundationThickness,
    ).walls;
    const doors = planes.filter((p) => p.label.startsWith('door')).length;
    const windows = planes.filter((p) => p.label.startsWith('window')).length;
    const art = collectWallArt(planes, this.queries.meshes.entities).length;
    const parts = [`${walls.length} wall${walls.length === 1 ? '' : 's'}`];
    if (doors) parts.push(`${doors} door${doors === 1 ? '' : 's'}`);
    if (windows) parts.push(`${windows} window${windows === 1 ? '' : 's'}`);
    if (art) parts.push(`${art} picture${art === 1 ? '' : 's'} on the walls`);
    app.setValue(AppState, 'roomSetupInfo', parts.join(', '));
    app.setValue(AppState, 'spaceSetupWalls', walls.length);
  }

  /** Lines along every plane's outline, coloured by kind, and boxes round pictures. */
  private drawPreview(planes: ScanPlane[]): void {
    const art = collectWallArt(planes, this.queries.meshes.entities);
    const key = `${planes.length}:${art.length}:${this.changedAt}:${art.map((a) => a.corners.map((c) => `${c.x.toFixed(2)},${c.y.toFixed(2)},${c.z.toFixed(2)}`).join(';')).join('|')}`;
    if (key === this.previewKey) return;
    this.previewKey = key;
    for (const c of [...this.preview.children]) {
      c.removeFromParent();
      (c as LineSegments).geometry?.dispose();
    }
    const buckets: Record<string, number[]> = { wall: [], door: [], window: [], art: [] };
    for (const p of planes) {
      const k = kindOf(p.label);
      if (!k || k === 'art') continue;
      for (let i = 0; i < p.points.length; i++) {
        const a = p.points[i]!;
        const b = p.points[(i + 1) % p.points.length]!;
        buckets[k]!.push(a.x, a.y, a.z, b.x, b.y, b.z);
      }
    }
    for (const a of art) {
      // The box's outline on the wall: its corners' extent, drawn as a rectangle at the box's middle depth.
      const xs = a.corners.map((c) => c.x),
        ys = a.corners.map((c) => c.y),
        zs = a.corners.map((c) => c.z);
      const [x0, x1, y0, y1, z0, z1] = [
        Math.min(...xs),
        Math.max(...xs),
        Math.min(...ys),
        Math.max(...ys),
        Math.min(...zs),
        Math.max(...zs),
      ];
      const e = [
        [x0, z0],
        [x1, z0],
        [x1, z1],
        [x0, z1],
      ];
      for (let i = 0; i < 4; i++) {
        const [ax, az] = e[i]!,
          [bx, bz] = e[(i + 1) % 4]!;
        buckets.art!.push(ax!, y0, az!, bx!, y0, bz!, ax!, y1, az!, bx!, y1, bz!, ax!, y0, az!, ax!, y1, az!);
      }
    }
    for (const [k, list] of Object.entries(buckets)) {
      if (!list.length) continue;
      const g = new BufferGeometry();
      g.setAttribute('position', new BufferAttribute(new Float32Array(list), 3));
      const line = new LineSegments(g, this.mat[k]);
      line.name = `SpaceSetupPreview:${k}`;
      line.frustumCulled = false;
      this.preview.add(line);
    }
  }

  /** Raw labels as Quest gives them, for the debug report (logged when they change). */
  private report(): void {
    if (this.elapsed < this.reportAt) return;
    this.reportAt = this.elapsed + 0.5;
    const planes = [...this.queries.planes.entities].map((e) => String(rawPlane(e)?.semanticLabel ?? ''));
    const meshes = [...this.queries.meshes.entities].map((e) => String(e.getValue(XRMesh, 'semanticLabel') ?? ''));
    const line = `planes ${planes.length}: ${tally(planes)}; meshes ${meshes.length}: ${tally(meshes)}`;
    debugLog.live.spaceSetup = line;
    debugLog.live.spaceSetupPreviewBuilds = spaceSetupWork.reconstructions;
    if (line !== this.reported) {
      this.reported = line;
      console.info(`[space-setup] ${line}`);
    }
  }
}
