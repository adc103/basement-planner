import { formatLength } from '../core/units.js';
import { createSystem, XRMesh, XRPlane, type Entity } from '@iwsdk/core';
import { appContext } from '../app/context.js';
import { AppState } from '../app-state-component.js';
import { worldToPlan } from '../core/alignment.js';
import { replaceExistingWalls } from '../core/ops.js';
import { scanSignature, wallsFromScan, type ScanPlane } from '../core/roomScan.js';
import { mToIn } from '../core/units.js';
import { attachWallItems } from '../core/wallItems.js';
import { collectPlanes, wallArtItems } from './space-setup.js';
import { roomState } from '../app/plan-space.js';

/** Wait this long after the last plane change before importing (planes arrive in bursts). */
/** How often to look for changed pictures, seconds. */
const PICTURES_EVERY_S = 1;

/** Floor height from Space Setup's floor planes (world meters), 0 when there are none. */
function floorHeight(planes: ScanPlane[]): number {
  const ys = planes.filter((p) => p.label === 'floor').flatMap((p) => p.points.map((q) => q.y));
  return ys.length ? ys.reduce((a, b) => a + b, 0) / ys.length : 0;
}

const SETTLE_S = 1.5;

/**
 * Brings in the walls from the headset's Space Setup as real (existing)
 * walls. Runs on its own once the room's planes have settled, when Space
 * Setup changed since the last import (and auto-import is on), or when the
 * menu's Import room button sets `importRequested`.
 */
export class RoomImportSystem extends createSystem({
  app: { required: [AppState] },
  planes: { required: [XRPlane] },
  meshes: { required: [XRMesh] },
}) {
  private changedAt = -1;
  private elapsed = 0;

  private refusedSignature = '';
  private hinted = '';

  init(): void {
    const touch = () => {
      this.changedAt = this.elapsed;
    };
    this.cleanupFuncs.push(
      this.queries.planes.subscribe('qualify', touch),
      this.queries.planes.subscribe('disqualify', touch),
    );
  }

  update(delta: number): void {
    this.elapsed += delta;
    const app = this.queries.app.entities.values().next().value;
    if (!app) return;
    const requested = app.getValue(AppState, 'importRequested') ?? false;
    const settled = this.changedAt >= 0 && this.elapsed - this.changedAt > SETTLE_S;
    // Room coordinates aren't trustworthy while the plan's place is restoring or lost: wait.
    if (!roomState.ready) {
      if (requested) {
        app.setValue(AppState, 'importRequested', false);
        app.setValue(AppState, 'message', 'Put the plan back in place first (Realign to room), then import.');
      }
      return;
    }
    this.syncPictures(app);
    if (!requested && !settled) return;
    if (requested) app.setValue(AppState, 'importRequested', false);
    if (settled) this.changedAt = -1;
    this.importRoom(app, requested);
  }

  /**
   * Pictures, on their own clock: Space Setup's wall art can arrive later (a
   * labelled mesh after the planes) or change while the walls stay put, and
   * neither should need the walls rebuilt or a manual re-import. Every second
   * or so, if what is recognised changed, the scanned pictures on the real
   * walls are replaced (your own stay). One undo step each time.
   */
  private syncPictures(app: Entity): void {
    if (this.elapsed < this.picturesAt) return;
    this.picturesAt = this.elapsed + PICTURES_EVERY_S;
    const { session } = appContext();
    const { store } = session;
    const plan = store.plan;
    if (!plan.walls.some((w) => w.kind === 'existing' && w.source === 'scan')) return;
    const planes = collectPlanes(this.queries.planes.entities);
    // Only from a real look at this room: no planes (session ended, data
    // gone) or a different room's walls leave the saved pictures alone.
    const { transform } = appContext();
    const seen = wallsFromScan(planes, (w) => ({ p: worldToPlan(transform, { x: w.x, z: w.z }), y: w.y }), plan.settings.foundationThickness);
    if (seen.walls.length < 2 || scanSignature(seen.walls, []) !== plan.settings.scanSignature) return;
    const floorY = floorHeight(planes);
    const art = wallArtItems(planes, this.queries.meshes.entities, floorY);
    const key = art.map((a) => a.corners.map((c) => `${Math.round(c.p.x)},${Math.round(c.p.y)},${Math.round(c.z)}`).join(';')).sort().join('|');
    const wallsKey = plan.walls.map((w) => w.id).join(',');
    if (key === this.picturesKey && wallsKey === this.picturesWalls) return;
    const first = this.picturesKey === null;
    this.picturesKey = key;
    this.picturesWalls = wallsKey;
    const items = attachWallItems(plan, art);
    const current = plan.wallItems.filter((i) => i.source === 'scan');
    const same = (a: typeof items[number], b: typeof items[number]) => a.wallId === b.wallId && a.side === b.side && Math.abs(a.u0 - b.u0) < 1 && Math.abs(a.u1 - b.u1) < 1 && Math.abs(a.v0 - b.v0) < 1 && Math.abs(a.v1 - b.v1) < 1;
    if (items.length === current.length && items.every((i) => current.some((c) => same(i, c)))) return;
    store.edit('Pictures from Space Setup', (d) => {
      d.wallItems = [...d.wallItems.filter((i) => i.source !== 'scan'), ...items];
    });
    app.setValue(AppState, 'wallItems', store.plan.wallItems.length);
    if (!first) app.setValue(AppState, 'message', `Space Setup's pictures updated: ${items.length} on the real walls.`);
  }
  private picturesAt = 0;
  private picturesKey: string | null = null;
  private picturesWalls = '';

  private importRoom(app: Entity, manual: boolean): void {
    const { session, transform } = appContext();
    const { store } = session;
    const planes: ScanPlane[] = collectPlanes(this.queries.planes.entities);
    const settings = store.plan.settings;
    const result = wallsFromScan(planes, (w) => ({ p: worldToPlan(transform, { x: w.x, z: w.z }), y: w.y }), settings.foundationThickness);
    if (!result.walls.length) {
      if (manual) app.setValue(AppState, 'message', 'No Space Setup walls found. Run Space Setup in the headset settings first.');
      return;
    }
    app.setValue(AppState, 'spaceSetupWalls', result.walls.length);
    const signature = scanSignature(result.walls, []);
    if (!manual && signature === settings.scanSignature) return;
    // Already refused for this Space Setup version: wait for you to Import room.
    if (!manual && signature === this.refusedSignature) return;
    if (!manual && !settings.autoImportScan) {
      // Never change the plan unasked (a stale Space Setup would look like an
      // old room appearing); just say a scan is available, once.
      if (signature !== this.hinted) {
        this.hinted = signature;
        app.setValue(AppState, 'message', `Space Setup has ${result.walls.length} walls. Use Import room to add them as real walls.`);
      }
      return;
    }
    const height =
      result.floorY !== null && result.ceilingY !== null && result.ceilingY > result.floorY
        ? Math.round(mToIn(result.ceilingY - result.floorY))
        : settings.wallHeight;
    let count = 0;
    const refusedBefore = store.blocked.count;
    let pictures = 0;
    store.edit('Import room', (d) => {
      count = replaceExistingWalls(d, result.walls, height);
      // Pictures Space Setup recognised hang on the real walls they are on (replacing the last import's).
      const items = attachWallItems(d as never, wallArtItems(planes, this.queries.meshes.entities, result.floorY ?? 0));
      const ids = new Set(d.walls.map((w) => w.id));
      d.wallItems = [...d.wallItems.filter((i) => i.source !== 'scan' && ids.has(i.wallId)), ...items];
      pictures = items.length;
      d.settings.scanSignature = signature;
      // New walls go up to the ceiling that Space Setup measured (the ceiling tool can refine it).
      if (height !== settings.wallHeight && height > 72 && height < 180) d.settings.wallHeight = height;
    });
    if (store.blocked.count !== refusedBefore) {
      // Refused to protect your edits (nothing changed). A background refresh
      // says so once per Space Setup version; Import room says it every time.
      this.refusedSignature = signature;
      app.setValue(AppState, 'message', manual ? store.blocked.message : `Space Setup changed, but updating the real walls would lose your edits. Use Import room to see why.`);
      return;
    }
    const planned = store.plan.walls.some((w) => w.kind !== 'existing');
    app.setValue(AppState, 'wallItems', store.plan.wallItems.length);
    const pics = pictures ? ` ${pictures} picture${pictures === 1 ? '' : 's'} on them.` : '';
    app.setValue(AppState, 'message', `Imported ${count} real walls.${pics} Ceiling ${formatLength(height)}.${planned ? '' : ' Next: Add, then Wall.'}`);
  }
}
