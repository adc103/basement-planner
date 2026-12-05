import { formatLength } from '../core/units.js';
import { createSystem, Vector3, XRPlane, type Entity } from '@iwsdk/core';
import { appContext } from '../app/context.js';
import { AppState } from '../app-state-component.js';
import { worldToPlan } from '../core/alignment.js';
import { replaceExistingWalls } from '../core/ops.js';
import { scanSignature, wallsFromScan, type ScanPlane } from '../core/roomScan.js';
import { mToIn } from '../core/units.js';

/** Wait this long after the last plane change before importing (planes arrive in bursts). */
const SETTLE_S = 1.5;

type RawPlane = { semanticLabel?: string; polygon?: DOMPointReadOnly[] };

/**
 * Brings in the walls from the headset's Space Setup as real (existing)
 * walls. Runs on its own once the room's planes have settled, when Space
 * Setup changed since the last import (and auto-import is on), or when the
 * menu's Import room button sets `importRequested`.
 */
export class RoomImportSystem extends createSystem({
  app: { required: [AppState] },
  planes: { required: [XRPlane] },
}) {
  private changedAt = -1;
  private elapsed = 0;
  private v = new Vector3();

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
    if (!requested && !settled) return;
    if (requested) app.setValue(AppState, 'importRequested', false);
    if (settled) this.changedAt = -1;
    this.importRoom(app, requested);
  }

  private importRoom(app: Entity, manual: boolean): void {
    const { session, transform } = appContext();
    const { store } = session;
    const planes: ScanPlane[] = [];
    for (const entity of this.queries.planes.entities) {
      const raw = (entity.getValue(XRPlane, '_plane' as never) ?? entity.getValue(XRPlane, 'plane' as never)) as unknown as RawPlane | undefined;
      const obj = entity.object3D;
      if (!raw?.polygon || !obj) continue;
      obj.updateMatrixWorld(true);
      const points = raw.polygon.map((p) => {
        this.v.set(p.x, p.y, p.z).applyMatrix4(obj.matrixWorld);
        return { x: this.v.x, y: this.v.y, z: this.v.z };
      });
      planes.push({ label: (raw.semanticLabel ?? '').toLowerCase(), points });
    }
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
    store.edit('Import room', (d) => {
      count = replaceExistingWalls(d, result.walls, height);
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
    app.setValue(AppState, 'message', `Imported ${count} real walls. Ceiling ${formatLength(height)}.${planned ? '' : ' Next: Draw, then Wall.'}`);
  }
}
