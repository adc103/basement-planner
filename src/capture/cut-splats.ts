import { hiddenPortalState } from './hidden-portals.js';
import {
  type Camera,
  Euler,
  type Group,
  Matrix4,
  type Object3D,
  Quaternion,
  Vector3,
  type WebGLRenderer,
} from '@iwsdk/core';
import { IDENTITY } from '../core/alignment.js';
import { captureObjectPose } from '../core/scanFit.js';
import { faceAt, findRoomFaces, type RoomFace } from '../core/rooms.js';
import { EYE_MAX_Y, EYE_MIN_Y, eyeSideOf, type VisRegion, type VisWindow } from '../core/splatVisibility.js';
import { wallEnds } from '../core/ops.js';
import { INCH_M } from '../core/units.js';
import type { Plan } from '../core/plan.js';
import { LatestJob } from './latest-job.js';
import { CutSplatMesh } from './cut-splat-mesh.js';
import { LowResSplats } from './low-res-splats.js';
import type { HideFill } from '../core/hide-fill.js';
import type { CutWorkerReply, CutWorkerRequest } from './cut-splat-messages.js';
import { cutWindows } from './cut-windows.js';
import { debugLog } from '../app/debug-report.js';
import { describeSplatSettings, perfOverride, scanResolution, splatSettings } from './splat-settings.js';

/**
 * GPU memory the cut-out sets may hold together (64 bytes a splat). Past it,
 * the least recently shown sets go (they are rebuilt, from the saved pruning,
 * if needed again). A side of a big room is about 5-10 MB.
 */
const SET_MEMORY_BYTES = 96 * 1048576;
/** Walk this far and the hidden objects' stand-ins are put in order again. */
const RESORT_M = 0.2;

/**
 * The see-through cuts' splat renderer: one CutSplatMesh per
 * combination of sides you can stand on (for each cut, only what is beyond
 * it from your side). Your current combination is built first, then each one
 * a single wall crossing away in the background, so walking through a cut
 * swaps at once. The worker (cut-splat-worker) holds the decoded capture and
 * builds the sets; nothing is drawn for a combination not built yet.
 */
export class CutSplats {
  private worker: Worker | null = null;
  private loadedFor = '';
  private loading: Promise<boolean> | null = null;
  private count = 0;
  private sets = new Map<string, CutSplatMesh>();
  private notes = new Map<string, string>();
  private base = '';
  private queued = '';
  private toPlan: number[] | null = null;
  private jobs = new LatestJob<Job>((job, current) => this.run(job, current));
  private nextId = 0;
  /** Sets shown in full, waiting for their pruned version: build id to which set. */
  private building = new Map<number, { base: string; combo: string; full: number }>();
  private hiddenUnder?: CutSplatMesh;
  private hiddenOver?: CutSplatMesh;
  /** What stands in for the hidden objects, with the request it answers (0 for none yet). */
  hidden: { id: number; key: string; fills: HideFill[]; failed: boolean } = { id: 0, key: '', fills: [], failed: false };
  private hiddenToPlan: Matrix4 | null = null;
  private sortedAt = new Vector3(Infinity, 0, 0);
  private sorting = false;
  private tmpEye = new Vector3();
  private hiddenKey = '';
  private hiddenRequest = 0;
  private pending = new Map<number, (r: Extract<CutWorkerReply, { type: 'built' }>) => void>();
  private region: VisRegion | null = null;
  private faces: RoomFace[] = [];
  private regionAt?: Plan;
  private regionKey = '';
  private tmpHead = new Vector3();
  /** Which set is drawn this frame ('' for none), and its splat count. */
  shown = { combo: '', count: 0 };
  /** Uploads sets to the GPU as they arrive (set by the splat system); without it they go up on first draw. */
  renderer: WebGLRenderer | null = null;
  /** When each set was last drawn (frame count), for dropping the least recent over the memory cap. */
  private lastShown = new Map<string, number>();
  private frame = 0;

  /** Draws the shown set at the Scan resolution choice in XR, when it is below full. */
  private readonly lowRes = new LowResSplats(1);

  /** The parent the meshes hang under: the scan's upright frame. */
  constructor(private parent: Group) {
    parent.add(this.lowRes.quad);
  }

  get loaded(): boolean {
    return this.count > 0;
  }

  /** Decode this capture's SPZ in the worker (once per capture). */
  load(key: string, bytes: () => Promise<Uint8Array | null>, maxDegree: number): Promise<boolean> {
    if (this.loadedFor === key && this.loading) return this.loading;
    this.unload();
    this.loadedFor = key;
    this.loading = (async () => {
      const raw = await bytes();
      if (!raw || this.loadedFor !== key) return false;
      this.worker = new Worker(new URL('./cut-splat-worker.ts', import.meta.url), { type: 'module' });
      const worker = this.worker;
      const reply = await new Promise<Extract<CutWorkerReply, { type: 'loaded' }>>((resolve) => {
        worker.onmessage = (e: MessageEvent<CutWorkerReply>) => {
          const r = e.data;
          if (r.type === 'loaded') resolve(r);
          else if (r.type === 'built') this.pending.get(r.id)?.(r);
          else if (r.type === 'pruned') this.swapPruned(r);
          else if (r.type === 'hidden-built' || r.type === 'hidden-failed' || r.type === 'hidden-sorted' || r.type === 'hidden-pruned') this.takeHidden(r);
        };
        worker.onerror = (e) => resolve({ type: 'loaded', ok: false, error: e.message || 'worker failed' });
        const req: CutWorkerRequest = {
          type: 'load',
          key,
          bytes: raw.slice(),
          maxDegree,
          packed: splatSettings.packed > 0,
        };
        worker.postMessage(req);
      });
      if (this.loadedFor !== key) return false;
      if (!reply.ok) {
        console.error(`[cut-splats] could not load: ${reply.error}`);
        return false;
      }
      this.count = reply.count;
      debugLog.live.splatLoad = `decode ${Math.round(reply.ms)} ms (worker), ${reply.count.toLocaleString()} splats, own cut-out renderer`;
      console.info(`[cut-splats] ${debugLog.live.splatLoad}`);
      return true;
    })();
    return this.loading;
  }

  unload(): void {
    this.jobs.cancel();
    this.hiddenRequest++;
    this.hiddenKey = '';
    this.dropHidden();
    for (const resolve of this.pending.values())
      resolve({ type: 'built', id: -1, data: new Float32Array(0), count: 0, ms: 0 });
    this.pending.clear();
    this.building.clear();
    this.worker?.terminate();
    this.worker = null;
    this.clearSets();
    this.base = this.queued = '';
    this.loadedFor = '';
    this.loading = null;
    this.count = 0;
    this.toPlan = null;
  }

  private clearSets(): void {
    for (const m of this.sets.values()) m.dispose();
    this.sets.clear();
    this.notes.clear();
    this.lastShown.clear();
  }

  /**
   * Each frame while cut-outs show: (re)build what the cuts, the scan's
   * placement and the walls need, and show the set for the side of each cut
   * the head is on. `drawing` false hides everything.
   */
  update(
    drawing: boolean,
    plan: Plan,
    pose: { x: number; y: number; yaw: number } | null,
    floorY: number,
    upright: Quaternion,
    head: Object3D,
    planSpace: Object3D,
  ): void {
    const base = this.loaded && pose && cutWindows.windows.length > 0 ? this.baseKey(plan, pose, floorY) : '';
    if (base !== this.base) {
      this.base = base;
      this.queued = '';
      this.jobs.cancel();
      this.clearSets();
      this.toPlan = base ? splatToPlan(pose!, floorY, upright) : null;
    }
    let combo = '';
    if (base && this.region && this.toPlan) {
      combo = this.eyeCombo(head, planSpace);
      if (!this.sets.has(combo)) this.want(base, combo);
      else if (!this.jobs.busy) {
        const next = nextSetToPrepare(combo, cutWindows.windows, (c) => this.sets.has(c));
        if (next) this.want(base, next);
      }
    }
    const set = drawing && combo && !perfOverride.hideScan ? this.sets.get(combo) : undefined;
    this.frame++;
    if (set) this.lastShown.set(combo, this.frame);
    for (const [c, m] of this.sets) m.visible = !!set && c === combo;
    const scale = scanResolution();
    if (scale !== this.lowRes.scale) debugLog.live.splatSettings = describeSplatSettings(splatSettings, scale);
    this.lowRes.scale = scale;
    this.lowRes.show(set ?? null, this.lowRes.scale < 1 && !!this.renderer?.xr.isPresenting);
    this.shown = set ? { combo, count: set.count } : { combo: '', count: 0 };
    if (set) debugLog.live.splatCut = this.notes.get(combo) ?? '';
  }

  /** Draw the lower-resolution eye images for this frame (the scene's onBeforeRender; see LowResSplats). */
  prepareLowRes(renderer: WebGLRenderer, camera: Camera): void {
    this.lowRes.prepare(renderer, camera);
  }

  /**
   * Each frame: asks for what stands in for the hidden objects when they, the
   * walls or the scan's placement change, and keeps it in order for the head.
   * What is shown stays until the new one is ready.
   */
  updateHidden(
    drawing: boolean,
    pose: { x: number; y: number; yaw: number } | null,
    floorY: number,
    upright: Quaternion,
    head: Object3D,
    planSpace: Object3D,
    inView = true,
  ): boolean {
    const targets = hiddenPortalState.targets;
    const key =
      this.loaded && pose && targets.length
        ? hiddenPortalState.candidateKey + '|' + pose.x + ',' + pose.y + ',' + pose.yaw + ',' + floorY
        : '';
    if (key !== this.hiddenKey) {
      this.hiddenKey = key;
      const id = ++this.hiddenRequest;
      if (!key) this.dropHidden();
      else if (pose && this.worker) {
        const toPlan = splatToPlan(pose, floorY, upright);
        this.hiddenPlans.set(id, new Matrix4().fromArray(toPlan).invert());
        this.worker.postMessage({ type: 'build-hidden', id, toPlan, targets, prune: splatSettings.prune > 0 } satisfies CutWorkerRequest);
      }
    }
    // Out of sight, nothing of it is drawn; it is still kept in order for when you look back.
    const show = drawing && !!key && inView;
    for (const mesh of [this.hiddenUnder, this.hiddenOver]) if (mesh) mesh.visible = show;
    if (drawing && key && this.hiddenOver && this.hiddenToPlan && !this.sorting) {
      const p = head.getWorldPosition(this.tmpHead);
      planSpace.updateMatrixWorld();
      planSpace.worldToLocal(p);
      if (p.distanceToSquared(this.sortedAt) > RESORT_M ** 2) {
        this.sortedAt.copy(p);
        this.sorting = true;
        const e = this.tmpEye.copy(p).applyMatrix4(this.hiddenToPlan);
        this.worker?.postMessage({ type: 'sort-hidden', id: this.hidden.id, eye: [e.x, e.y, e.z] } satisfies CutWorkerRequest);
      }
    }
    return show && !!this.hiddenOver;
  }
  /** Plan space back to the capture's own frame, per request. */
  private hiddenPlans = new Map<number, Matrix4>();
  private takeHidden(r: Extract<CutWorkerReply, { type: 'hidden-built' | 'hidden-failed' | 'hidden-sorted' | 'hidden-pruned' }>): void {
    if (r.type === 'hidden-sorted') {
      this.sorting = false;
      if (r.id !== this.hidden.id) return;
      this.hiddenUnder?.setOrder(r.under);
      this.hiddenOver?.setOrder(r.over);
      return;
    }
    if (r.id !== this.hiddenRequest || !this.hiddenKey) return;
    if (r.type === 'hidden-pruned') {
      if (r.id !== this.hidden.id) return;
      const shown = !!this.hiddenOver?.visible, before = (this.hiddenUnder?.count ?? 0) + (this.hiddenOver?.count ?? 0);
      this.hiddenUnder?.dispose();
      this.hiddenOver?.dispose();
      this.setHidden(r.under, r.over, shown);
      const kept = this.hiddenUnder!.count + this.hiddenOver!.count;
      debugLog.live.hidden = `${this.hidden.fills.length} hidden, ${kept.toLocaleString()} of ${before.toLocaleString()} splats kept after leaving out those that never show (${r.ms ? `${r.eyes} eyes in ${Math.round(r.ms)} ms, worker` : 'saved'})`;
      return;
    }
    if (r.type === 'hidden-failed') {
      console.error(`[hidden] could not rebuild what is behind: ${r.error}`);
      this.hidden = { ...this.hidden, id: r.id, key: this.hiddenKey, failed: true };
      return;
    }
    const inverse = this.hiddenPlans.get(r.id) ?? null;
    this.dropHidden();
    this.hiddenToPlan = inverse;
    this.setHidden(r.under, r.over, false);
    this.hidden = { id: r.id, key: this.hiddenKey, fills: r.fills, failed: false };
    debugLog.live.hidden = `${r.fills.length} hidden, ${(this.hiddenUnder!.count + this.hiddenOver!.count).toLocaleString()} splats, built in ${Math.round(r.ms)} ms (worker)`;
  }
  private setHidden(under: Float32Array | Uint32Array, over: Float32Array | Uint32Array, visible: boolean): void {
    this.hiddenUnder = new CutSplatMesh(under, 'under');
    this.hiddenOver = new CutSplatMesh(over, 'over');
    for (const mesh of [this.hiddenUnder, this.hiddenOver]) {
      mesh.visible = visible;
      this.parent.add(mesh);
      if (this.renderer) mesh.upload(this.renderer);
    }
  }
  private dropHidden(): void {
    this.hiddenUnder?.dispose();
    this.hiddenOver?.dispose();
    this.hiddenUnder = this.hiddenOver = undefined;
    this.hiddenPlans.clear();
    this.hiddenToPlan = null;
    this.sortedAt.set(Infinity, 0, 0);
    this.sorting = false;
    this.hidden = { id: 0, key: '', fills: [], failed: false };
  }

  private want(base: string, combo: string): void {
    if (this.queued === combo) return;
    this.queued = combo;
    this.jobs.want({
      base,
      combo,
      toPlan: this.toPlan!,
      windows: cutWindows.windows.map((w, i) => {
        const side = combo[i] === '+' ? 1 : -1;
        const room = this.roomRegion(w, side);
        return {
          ...w,
          outline: w.outline.map((p) => ({ ...p })),
          eyeSide: side,
          ...(room ? { eyeRegion: room } : {}),
        } as VisWindow;
      }),
      region: { ...this.region! },
    });
  }

  private async run(job: Job, current: () => boolean): Promise<void> {
    const worker = this.worker;
    if (!worker) return;
    const id = ++this.nextId;
    try {
      const reply = await new Promise<Extract<CutWorkerReply, { type: 'built' }>>((resolve) => {
        this.pending.set(id, resolve);
        const req: CutWorkerRequest = {
          type: 'build',
          id,
          base: job.base,
          toPlan: job.toPlan,
          windows: job.windows,
          region: job.region,
          prune: splatSettings.prune > 0,
        };
        worker.postMessage(req);
      });
      this.pending.delete(id);
      if (!current() || job.base !== this.base || reply.id !== id) return;
      const t0 = performance.now();
      const mesh = new CutSplatMesh(reply.data);
      mesh.visible = false;
      this.parent.add(mesh);
      const gpuMs = this.place(job.combo, mesh);
      const full = reply.prunedFrom ?? reply.count;
      if (reply.prunedFrom === undefined) this.building.set(id, { base: job.base, combo: job.combo, full });
      const share = this.count ? Math.round((full / this.count) * 100) : 0;
      const pruned =
        reply.prunedFrom !== undefined
          ? `${reply.count.toLocaleString()} of ${full.toLocaleString()} kept (${Math.round((reply.count / Math.max(1, full)) * 100)}%) by the saved pruning; `
          : '';
      const note = `${pruned}${full.toLocaleString()} of ${this.count.toLocaleString()} splats (${share}%) for sides [${job.combo}] of ${job.windows.length} cut(s); built in ${Math.round(reply.ms)} ms (worker), made in ${Math.round(performance.now() - t0 - gpuMs)} ms + sent to the GPU in ${Math.round(gpuMs)} ms; ${this.memory()}`;
      this.notes.set(job.combo, note);
      console.info(`[cut-splats] ${note}`);
    } finally {
      if (this.queued === job.combo) this.queued = '';
    }
  }

  /** A set's pruned version arrived: swap it in if that set is still the one shown for its sides. */
  private swapPruned(r: Extract<CutWorkerReply, { type: 'pruned' }>): void {
    const b = this.building.get(r.id);
    this.building.delete(r.id);
    if (!b || b.base !== this.base || !this.sets.has(b.combo)) return;
    // Nothing pruned (no eye could look through): keep the set shown.
    if (r.count === b.full) {
      console.info(`[cut-splats] [${b.combo}] not pruned (${r.eyes} eyes looked through)`);
      return;
    }
    const old = this.sets.get(b.combo)!;
    const t0 = performance.now();
    const mesh = new CutSplatMesh(r.data);
    mesh.visible = old.visible;
    this.parent.add(mesh);
    const gpuMs = this.place(b.combo, mesh);
    const note = `${r.count.toLocaleString()} of ${b.full.toLocaleString()} kept (${Math.round((r.count / Math.max(1, b.full)) * 100)}%) after pruning never-visible splats from ${r.eyes} eyes in ${Math.round(r.ms)} ms (worker), made in ${Math.round(performance.now() - t0 - gpuMs)} ms + sent to the GPU in ${Math.round(gpuMs)} ms; ${this.notes.get(b.combo) ?? ''}`;
    this.notes.set(b.combo, note);
    console.info(`[cut-splats] [${b.combo}] ${note}`);
  }

  /**
   * A new set for these sides: replaces the old one, goes to the GPU now
   * (not in the frame that first shows it), and the least recently shown
   * other sets go once all of them pass SET_MEMORY_BYTES. ms spent uploading.
   */
  private place(combo: string, mesh: CutSplatMesh): number {
    this.sets.get(combo)?.dispose();
    this.sets.set(combo, mesh);
    this.lastShown.set(combo, this.frame);
    const ms = this.renderer ? mesh.upload(this.renderer) : 0;
    let total = 0;
    for (const m of this.sets.values()) total += m.bytes;
    const others = [...this.sets.keys()]
      .filter((c) => c !== combo && c !== this.shown.combo)
      .sort((a, b) => (this.lastShown.get(a) ?? 0) - (this.lastShown.get(b) ?? 0));
    for (const c of others) {
      if (total <= SET_MEMORY_BYTES) break;
      const m = this.sets.get(c)!;
      total -= m.bytes;
      m.dispose();
      this.sets.delete(c);
      this.notes.delete(c);
      this.lastShown.delete(c);
    }
    return ms;
  }

  /** Sets held and their GPU memory, for the debug report. */
  private memory(): string {
    let total = 0;
    for (const m of this.sets.values()) total += m.bytes;
    return `${this.sets.size} set(s) in memory, ${(total / 1048576).toFixed(0)} MB on the GPU`;
  }

  /** Which side of each cut the head is on, '+' or '-' per cut. */
  private eyeCombo(head: Object3D, planSpace: Object3D): string {
    const p = head.getWorldPosition(this.tmpHead);
    planSpace.updateMatrixWorld();
    planSpace.worldToLocal(p);
    let combo = '';
    for (const w of cutWindows.windows) combo += eyeSideOf(w, p.x, p.z) > 0 ? '+' : '-';
    return combo;
  }

  private baseKey(plan: Plan, pose: { x: number; y: number; yaw: number }, floorY: number): string {
    if (plan !== this.regionAt) {
      this.regionAt = plan;
      this.region = eyeRegion(plan);
      this.faces = findRoomFaces(plan);
      this.regionKey = `${
        this.region
          ? Object.values(this.region)
              .map((v) => v.toFixed(2))
              .join(',')
          : 'none'
      };${this.faces.map((f) => f.key).join('/')}`;
    }
    return `${cutWindows.key}|${this.regionKey}|${pose.x},${pose.y},${pose.yaw},${floorY}`;
  }

  /** Where you can stand on one side of a cut: the enclosed room beyond that wall face, or null (the whole basement). */
  private roomRegion(w: VisWindow, side: 1 | -1): VisRegion | null {
    let u0 = Infinity,
      u1 = -Infinity;
    for (const p of w.outline) {
      u0 = Math.min(u0, p.u);
      u1 = Math.max(u1, p.u);
    }
    const u = (u0 + u1) / 2;
    const a = side > 0 ? w.b1 + 0.3 : w.b0 - 0.3;
    const x = w.ox + w.dx * u - w.dz * a;
    const z = w.oz + w.dz * u + w.dx * a;
    const face = faceAt(this.faces, { x: x / INCH_M, y: z / INCH_M });
    if (!face || face.inner.length < 3) return null;
    let minX = Infinity,
      maxX = -Infinity,
      minZ = Infinity,
      maxZ = -Infinity;
    for (const p of face.inner) {
      minX = Math.min(minX, p.x * INCH_M);
      maxX = Math.max(maxX, p.x * INCH_M);
      minZ = Math.min(minZ, p.y * INCH_M);
      maxZ = Math.max(maxZ, p.y * INCH_M);
    }
    const m = 0.1;
    return { minX: minX - m, maxX: maxX + m, minY: EYE_MIN_Y, maxY: EYE_MAX_Y, minZ: minZ - m, maxZ: maxZ + m };
  }
}

interface Job {
  base: string;
  combo: string;
  toPlan: number[];
  windows: VisWindow[];
  region: VisRegion;
}

/** The splats' own frame to plan-space meters (the scan's placement, room pose left out). */
function splatToPlan(pose: { x: number; y: number; yaw: number }, floorY: number, upright: Quaternion): number[] {
  const o = captureObjectPose(IDENTITY, pose, floorY);
  return new Matrix4()
    .compose(new Vector3(o.x, o.y, o.z), new Quaternion().setFromEuler(new Euler(0, o.rotY, 0)), new Vector3(1, 1, 1))
    .multiply(new Matrix4().makeRotationFromQuaternion(upright))
    .elements.slice();
}

/** Where eyes can be: inside the real walls' footprint, kneeling to standing height (null with no real walls). */
function eyeRegion(plan: Plan): VisRegion | null {
  let minX = Infinity,
    maxX = -Infinity,
    minZ = Infinity,
    maxZ = -Infinity;
  for (const w of plan.walls) {
    if (w.kind !== 'existing') continue;
    const { a, b } = wallEnds(plan, w);
    for (const p of [a, b]) {
      minX = Math.min(minX, p.x * INCH_M);
      maxX = Math.max(maxX, p.x * INCH_M);
      minZ = Math.min(minZ, p.y * INCH_M);
      maxZ = Math.max(maxZ, p.y * INCH_M);
    }
  }
  if (!Number.isFinite(minX)) return null;
  const m = 0.3;
  return { minX: minX - m, maxX: maxX + m, minY: EYE_MIN_Y, maxY: EYE_MAX_Y, minZ: minZ - m, maxZ: maxZ + m };
}

/**
 * The next set to have ready while the current one shows: the set for
 * walking through each wall with cuts (all of that wall's cuts flip
 * together), in the order the cuts come. Null once all are built.
 */
export function nextSetToPrepare(
  combo: string,
  windows: Parameters<typeof wallGroups>[0],
  has: (combo: string) => boolean,
): string | null {
  for (const group of wallGroups(windows)) {
    let next = combo;
    for (const i of group) next = next.slice(0, i) + (next[i] === '+' ? '-' : '+') + next.slice(i + 1);
    if (!has(next)) return next;
  }
  return null;
}

/**
 * Cuts grouped by the wall plane they are in (same line, within a few
 * centimetres): walking through that wall puts you on the other side of all
 * of them at once. Indices into `windows`.
 */
export function wallGroups(
  windows: { ox: number; oz: number; dx: number; dz: number; b0: number; b1: number }[],
): number[][] {
  const groups: number[][] = [];
  for (let i = 0; i < windows.length; i++) {
    const w = windows[i]!;
    const g = groups.find((members) => {
      const v = windows[members[0]!]!;
      // Parallel (either way round), and w's mid-slab on v's mid-slab line.
      if (Math.abs(w.dx * v.dz - w.dz * v.dx) > 0.02) return false;
      const wMid = { x: w.ox - w.dz * ((w.b0 + w.b1) / 2), z: w.oz + w.dx * ((w.b0 + w.b1) / 2) };
      const across = (wMid.x - v.ox) * -v.dz + (wMid.z - v.oz) * v.dx;
      return Math.abs(across - (v.b0 + v.b1) / 2) < 0.05;
    });
    if (g) g.push(i);
    else groups.push([i]);
  }
  return groups;
}
