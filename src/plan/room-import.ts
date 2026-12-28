import { layerShown } from '../app/show-layers.js';
import { ScanReveal } from './scan-reveal.js';
import { say } from '../app/say.js';
import { statusBus } from '../app/status-bus.js';
import { fixtureWallItems } from '../core/fixtures.js';
import { followFixtures } from '../core/hidden-regions.js';
import { fixturesFromScan, reconcileScanFixtures } from '../core/roomScan.js';
import { formatLength } from '../core/units.js';
import { createSystem, XRMesh, XRPlane, type Entity } from '@iwsdk/core';
import { appContext } from '../app/context.js';
import { AppState } from '../app-state-component.js';
import { worldToPlan } from '../core/alignment.js';
import { furniture, reconcileFurniture, sameLayout } from '../core/physical-memory.js';
import { replaceExistingWalls, wallEnds } from '../core/ops.js';
import { scanSignature, wallsFromScan, type ScanPlane } from '../core/roomScan.js';
import { mToIn } from '../core/units.js';
import { collectPlanes, scanFixtureItems } from './space-setup.js';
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
 * menu's Import Space Setup button sets `importRequested`.
 */
export class RoomImportSystem extends createSystem({
  app: { required: [AppState] },
  planes: { required: [XRPlane] },
  meshes: { required: [XRMesh] },
}) {
  private reveal?: ScanReveal;
  private changedAt = -1;
  private elapsed = 0;

  private refusedSignature = '';
  private hinted = '';

  init(): void {
    if (new URLSearchParams(location.search).get('roomfx') !== 'off') {
      this.reveal = new ScanReveal(this.world);
      this.cleanupFuncs.push(() => this.reveal?.dispose());
    }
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
    const xr = this.world.renderer.xr.getSession();
    if (!app || !xr || !roomState.ready || !layerShown(app,'realWalls')) this.reveal?.stop();
    else {
      const {store, review} = appContext().session;
      this.reveal?.step(delta, (xr as { frameRate?: number }).frameRate ?? 90, review.effectivePlan(store.plan));
    }
    if (!app) return;
    const requested = app.getValue(AppState, 'importRequested') ?? false;
    const settled = this.changedAt >= 0 && this.elapsed - this.changedAt > SETTLE_S;
    // Room coordinates aren't trustworthy while the plan's place is restoring or lost: wait.
    if (!roomState.ready) {
      if (requested) {
        app.setValue(AppState, 'importRequested', false);
        if (app.getValue(AppState, 'roomSetup') === 'importing') app.setValue(AppState, 'roomSetup', 'looking');
        say(app, 'Put the plan back in place first (Setup > Line up plan), then import.', 'error');
      }
      return;
    }
    this.syncFixtures(app);
    if (!requested && !settled) return;
    const { session } = appContext();
    if (!requested && (session.aiRequestPending || session.review.activeProposal)) return;
    if (requested) app.setValue(AppState, 'importRequested', false);
    if (settled) this.changedAt = -1;
    const fromCard = requested && app.getValue(AppState, 'roomSetup') === 'importing';
    const blocked = session.store.blocked.count;
    this.importRoom(app, requested);
    if (fromCard) {
      if (session.store.blocked.count !== blocked) {
        app.setValue(AppState, 'roomSetupInfo', session.store.blocked.message);
        app.setValue(AppState, 'roomSetup', 'import-failed');
      } else {
        const imported = session.store.plan.walls.some(w => w.kind === 'existing');
        app.setValue(AppState, 'roomSetup', imported ? 'done' : 'none');
      }
    }
  }

  /** Refresh detected fixtures independently of walls as Space Setup geometry arrives. */
  private syncFixtures(app: Entity): void {
    if (this.elapsed < this.fixturesAt) return;
    this.fixturesAt = this.elapsed + PICTURES_EVERY_S;
    const { session } = appContext();
    if (session.aiRequestPending || session.review.activeProposal) return;
    const { store } = session;
    const plan = store.plan;
    const imported=plan.walls.filter(w=>w.kind==='existing' && w.source==='scan');
    const memoryOnly=!imported.length;
    if (!this.world.renderer.xr.getSession() || session.comparison || this.elapsed-this.changedAt<SETTLE_S) return;
    const planes = collectPlanes(this.queries.planes.entities);
    // Only from a real look at this room: no planes (session ended, data
    // gone) or a different room's walls leave the saved pictures alone.
    const { transform } = appContext();
    const seen = wallsFromScan(
      planes,
      (w) => ({ p: worldToPlan(transform, { x: w.x, z: w.z }), y: w.y }),
      plan.settings.foundationThickness,
    );
    if (seen.walls.length < 3) return;
    const walls=seen.walls.map(({a,b,thickness})=>({a,b,thickness}));
    const reference=memoryOnly ? plan.roomMemory?.walls : imported.map(w=>wallEnds(plan,w));
    if (reference && scanSignature(walls,[])!==plan.settings.scanSignature && !sameLayout(reference,walls)) return;
    const floorY = floorHeight(planes);
    const detected = fixturesFromScan(plan, scanFixtureItems(planes, this.queries.meshes.entities, floorY));
    // Require the same set twice. Planes and boxes can arrive on different frames.
    const key=JSON.stringify([plan.createdAt,roomState.alignmentEpoch,memoryOnly,detected.map(f=>f.scanKey)]);
    // Motion below sensor noise should not churn the undo stack or autosave.
    const previous=memoryOnly?plan.roomMemory?.objects:plan.fixtures;
    const boxes=detected.filter(furniture);
    const stable=previous?.filter(furniture).filter(f=>f.observation?.state==='seen')??[];
    if (memoryOnly && stable.length===boxes.length && boxes.every(b=>stable.some(f=>{
      const o=f.observation!;
      return o.category===b.category && Math.hypot(o.x-b.x,o.y-b.y,o.z-b.z)<.5 &&
        Math.max(Math.abs(o.width-b.width),Math.abs(o.depth-b.depth),Math.abs(o.height-b.height))<.5 &&
        b.shape==='box' && Math.abs(Math.sin(o.yaw-b.yaw))<.01;
    }))) return;
    if (key!==this.pendingKey) {this.pendingKey=key;return;}
    if (memoryOnly) {
      if (!boxes.length || this.fixturesKey===key) return;
      if(store.refreshScanFixtures(snapshot=>{
        if (snapshot.createdAt!==plan.createdAt || snapshot.walls.some(w=>w.source==='scan')) return snapshot.fixtures;
        const old=snapshot.roomMemory?.objects??[];
        const next=reconcileFurniture(old,boxes,snapshot.settings.ignoredScanFixtures);
        return JSON.stringify(old)===JSON.stringify(next)?old:next;
      },reference??walls)) this.fixturesKey=key;
      return;
    }
    const wallsKey = plan.walls.map((w) => w.id).join(',');
    if (key === this.fixturesKey && wallsKey === this.fixturesWalls) return;
    const first = this.fixturesKey === null;
    if (
      !store.refreshScanFixtures((snapshot) => {
        if (snapshot.createdAt !== plan.createdAt || snapshot.settings.scanSignature !== plan.settings.scanSignature)
          return snapshot.fixtures;
        const fixtures = reconcileScanFixtures(
          snapshot,
          detected.filter((fixture) => {
            const attachment = fixture.attachment;
            return attachment.kind !== 'wall' || snapshot.walls.some((wall) => wall.id === attachment.wallId);
          }),
        );
        return JSON.stringify(fixtures) === JSON.stringify(snapshot.fixtures) ? snapshot.fixtures : fixtures;
      })
    )
      return;
    this.fixturesKey = key;
    this.fixturesWalls = wallsKey;
    if (store.plan === plan) return;
    const items = fixtureWallItems(store.plan);
    app.setValue(AppState, 'wallItems', items.length);
    // Refresh data during drawing, but preserve the wall tool's length/next-step
    // confirmation. A host-wall split can reattach fixtures without adding any.
    // A background refresh: a passing notice, never in place of what you just did.
    if (!first && !app.getValue(AppState, 'chain')) {
      const previousItems = fixtureWallItems(plan);
      const wallItemsChanged = JSON.stringify(previousItems) !== JSON.stringify(items);
      const unconfirmedFurniture = store.plan.fixtures.some(f => f.observation && f.observation.state !== 'seen');
      const message = wallItemsChanged
        ? `Space Setup's wall fixtures updated: ${items.length} on the real walls.`
        : unconfirmedFurniture
          ? 'Room updated. Unconfirmed furniture kept at its last location.'
          : 'Room furniture updated.';
      statusBus.confirm(message, performance.now());
    }
  }
  private pendingKey='';
  private fixturesAt = 0;
  private fixturesKey: string | null = null;
  private fixturesWalls = '';

  private importRoom(app: Entity, manual: boolean): void {
    const { session, transform } = appContext();
    const { store } = session;
    const planes: ScanPlane[] = collectPlanes(this.queries.planes.entities);
    const settings = store.plan.settings;
    const result = wallsFromScan(
      planes,
      (w) => ({ p: worldToPlan(transform, { x: w.x, z: w.z }), y: w.y }),
      settings.foundationThickness,
    );
    if (!result.walls.length) {
      if (manual) say(app, 'No Space Setup walls found. Run Space Setup in the headset settings first.', 'error');
      return;
    }
    app.setValue(AppState, 'spaceSetupWalls', result.walls.length);
    const signature = scanSignature(result.walls, []);
    if (!manual && signature === settings.scanSignature) return;
    // Already refused for this Space Setup version: wait for you to Import Space Setup.
    if (!manual && signature === this.refusedSignature) return;
    if (!manual && !settings.autoImportScan) {
      // Never change the plan unasked (a stale Space Setup would look like an
      // old room appearing); just say a scan is available, once.
      // While the start card is up it offers this itself.
      const asking = !['off', 'done'].includes(String(app.getValue(AppState, 'roomSetup') ?? 'off'));
      if (signature !== this.hinted && !asking) {
        this.hinted = signature;
        // A passing notice (the start card offers the import too), never in place of what you just did.
        statusBus.confirm(
          `Space Setup has ${result.walls.length} walls. Add them with Setup > Import Quest room.`,
          performance.now(),
        );
      }
      return;
    }
    const height =
      result.floorY !== null && result.ceilingY !== null && result.ceilingY > result.floorY
        ? Math.round(mToIn(result.ceilingY - result.floorY))
        : settings.wallHeight;
    let count = 0;
    const refusedBefore = store.blocked.count;
    let wallFixtures = 0;
    const imported = this.reveal && layerShown(app,'realWalls') ? new Map<string, number>() : undefined;
    const { fixtures: before, hiddenRegions } = store.plan;
    store.edit('Import Space Setup', (d) => {
      count = replaceExistingWalls(d, result.walls, height, imported);
      const detected = fixturesFromScan(d, scanFixtureItems(planes, this.queries.meshes.entities, result.floorY ?? 0));
      const fixtures = reconcileScanFixtures(d, detected);
      d.hiddenRegions = followFixtures(hiddenRegions, before, fixtures);
      d.fixtures = fixtures;
      wallFixtures = fixtureWallItems(d).length;
      delete d.roomMemory;
      d.settings.scanSignature = signature;
      // New walls go up to the ceiling that Space Setup measured (the ceiling tool can refine it).
      if (height !== settings.wallHeight && height > 72 && height < 180) d.settings.wallHeight = height;
    });
    if (store.blocked.count !== refusedBefore) {
      // Refused to protect your edits (nothing changed). A background refresh
      // says so once per Space Setup version; Import Space Setup says it every time.
      this.refusedSignature = signature;
      say(
        app,
        manual
          ? store.blocked.message
          : `Space Setup changed, but updating the real walls would lose your edits. Use Setup > Import Quest room to see why.`,
      );
      return;
    }
    if (count && imported && this.world.renderer.xr.getSession())
      this.reveal?.start(result.walls, height, session.review.effectivePlan(store.plan), imported);
    const planned = store.plan.walls.some((w) => w.kind !== 'existing');
    app.setValue(AppState, 'wallItems', fixtureWallItems(store.plan).length);
    const attached = wallFixtures ? ` ${wallFixtures} wall fixture${wallFixtures === 1 ? '' : 's'} on them.` : '';
    say(
      app,
      `Imported ${count} real walls.${attached} Ceiling ${formatLength(height)}.${planned ? '' : ' Next: Add, then Wall.'}`,
    );
  }
}
