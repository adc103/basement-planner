import { afterEach, describe, expect, it, vi } from 'vitest';
import { editTarget } from '../src/app/edit-target';
import { createAppContext } from '../src/app/context';
import { RoomImportSystem } from '../src/plan/room-import';
import { CutoutToolSystem } from '../src/tools/cutout-tool';
import { addWallBetween } from '../src/core/ops';
import { createPlanSession } from '../src/app/planSession';
import { readLayoutVariants } from '../src/app/plan-variants';
import { createEmptyPlan, FixtureSchema, RoomSchema } from '../src/core/plan';
import { loadSavedPlan, readUnreadablePlans, savePlan } from '../src/core/persistence';
import { setFloorLook, WHOLE_FLOOR } from '../src/core/finishes';
import { reconcileScanFixtures } from '../src/core/roomScan';
import { PlanStore } from '../src/core/store';
import { clearCapture, loadCaptureMesh, loadCaptureMeta, loadCaptureSplat, saveCapture, saveCaptureMeta, type CaptureMeta } from '../src/capture/capture-store';

const PLAN_KEY = 'bp:plan:v2';
const CAPTURE_KEY = 'bp:capture:v1';

function memoryStorage() {
  const values = new Map<string, string>();
  return {
    get length() { return values.size; },
    key: (index: number) => Array.from(values.keys())[index] ?? null,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('saved plans and variants', () => {
  it('keeps every unreadable plan and never writes over one it cannot copy', () => {
    const storage = memoryStorage();
    storage.setItem(PLAN_KEY, 'first broken');
    expect(savePlan(createEmptyPlan(), storage)).toBe(true);
    storage.setItem(PLAN_KEY, 'second broken');
    expect(loadSavedPlan(storage).warning).toContain('copy of the old one is kept');
    expect(readUnreadablePlans(storage)).toEqual(['first broken', 'second broken']);

    const full = memoryStorage();
    full.setItem(PLAN_KEY, 'precious');
    const set = full.setItem;
    full.setItem = (key, value) => {
      if (key !== PLAN_KEY) throw Error('quota');
      set(key, value);
    };
    expect(loadSavedPlan(full).warning).toContain('nothing will be saved over it');
    expect(savePlan(createEmptyPlan(), full)).toBe(false);
    expect(full.getItem(PLAN_KEY)).toBe('precious');
  });

  it('opens a new plan over unreadable data, keeps a copy of it, and rejects invalid plans', () => {
    const storage = memoryStorage();
    storage.setItem(PLAN_KEY, '{broken JSON');
    const session = createPlanSession({ storage });
    expect(session.loadWarning).toContain('could not be read');
    expect(session.restored).toBe(false);
    expect(savePlan(session.store.plan, storage)).toBe(true);
    expect(loadSavedPlan(storage).restored).toBe(true);
    const before = storage.getItem(PLAN_KEY);
    const invalid = createEmptyPlan();
    invalid.rooms.push({ ...RoomSchema.parse({ id: 'room', name: 'Room', seed: { x: 0, y: 0 } }), ceilingHeight: 0 });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(savePlan(invalid, storage)).toBe(false);
    expect(storage.getItem(PLAN_KEY)).toBe(before);
    session.dispose();
  });

  it('salvages valid layouts on either side of a malformed variant', () => {
    const plan = createEmptyPlan();
    const variants = readLayoutVariants(JSON.stringify({ active: 'active', list: [
      { id: 'left', name: 'Left', plan },
      { id: 'broken', name: 'Broken', plan: { version: -1 } },
      null,
      { id: 'active', name: 'Active', plan: null },
      { id: 'right', name: 'Right', plan },
      { id: 'left', name: 'Duplicate', plan },
    ] }));
    expect(variants.active).toBe('active');
    expect(variants.list.map(entry => entry.id)).toEqual(['left', 'active', 'right']);
    expect(variants.list[2]!.plan).toEqual(plan);
  });
});

describe('plan edits and background scanning', () => {
  function fixture(id: string, source: 'manual' | 'scan') {
    return FixtureSchema.parse({
      id, source, scanKey: source === 'scan' ? id : undefined,
      kind: 'real', shape: 'box', category: 'furniture', attachment: { kind: 'floor' }, x: 0, y: 0, z: 0, width: 24, depth: 12, height: 12,
    });
  }

  it('preserves undo and redo across fixture reordering and defers grouped edits', () => {
    const plan = createEmptyPlan();
    plan.fixtures = [fixture('old-scan', 'scan'), fixture('user', 'manual')];
    const store = new PlanStore(plan);
    store.edit('Move fixture', draft => { draft.fixtures[1]!.x = 24; });
    store.edit('Rename fixture', draft => { draft.fixtures[1]!.label = 'Saved name'; });
    store.undo();
    const refresh = (snapshot: typeof plan) => reconcileScanFixtures(snapshot, [fixture('new-scan', 'scan')]);
    store.begin('Drag');
    expect(store.refreshScanFixtures(refresh)).toBe(false);
    store.end();
    expect(store.refreshScanFixtures(refresh)).toBe(true);
    expect(store.undoLabel).toBe('Move fixture');
    expect(store.plan.fixtures.map(item => item.id)).toEqual(['user', 'old-scan']);
    expect(store.undo()).toBe('Move fixture');
    expect(store.plan.fixtures[0]!.x).toBe(0);
    expect(store.redo()).toBe('Move fixture');
    expect(store.plan.fixtures[0]!.x).toBe(24);
    expect(store.redo()).toBe('Rename fixture');
    expect(store.plan.fixtures[0]!.label).toBe('Saved name');
    expect(store.plan.fixtures[1]).toMatchObject({id:'old-scan',scanKey:'new-scan',observation:{state:'seen'}});
  });

  it('defers background fixture scans during an AI request and during proposal review', () => {
    const session = createPlanSession({ storage: null });
    createAppContext(session);
    const scanned = vi.fn(() => { throw new Error('should defer before reading geometry'); });
    const system = Object.create(RoomImportSystem.prototype);
    Object.assign(system, { fixturesAt: 0, elapsed: 2, queries: { planes: { get entities() { return scanned(); } } } });
    session.store.edit('Scanned wall', draft => {
      const id = addWallBetween(draft, { x: 0, y: 0 }, { x: 120, y: 0 }, { kind: 'existing', height: 96, thickness: 8 });
      draft.walls.find(wall => wall.id === id)!.source = 'scan';
    });
    session.aiRequestPending = true;
    system.syncFixtures({});
    session.aiRequestPending = false;
    system.elapsed = 4;
    session.review.propose(session.store.plan, { summary: 'Preview', changes: [{ kind:'patchSettings',patch:{defaultFloorFinish:'tile',applyToRooms:true}}] });
    expect(session.review.activeProposal).not.toBeNull();
    system.syncFixtures({});
    expect(scanned).not.toHaveBeenCalled();
    expect(session.store.undoLabel).toBe('Scanned wall');
    session.dispose();
  });

  it('commits the Cut-out gesture into Show after, with its own Undo', () => {
    const session = createPlanSession({ storage: null });
    createAppContext(session);
    session.store.edit('Real wall', draft => {
      addWallBetween(draft, { x: 0, y: 0 }, { x: 120, y: 0 }, { kind: 'existing', height: 96, thickness: 8 });
    });
    const base = session.store.plan;
    session.review.propose(base, { summary: 'Preview', changes: [{ kind:'patchSettings',patch:{defaultFloorFinish:'tile',applyToRooms:true}}] });
    const tool = Object.create(CutoutToolSystem.prototype);
    Object.assign(tool, { face: { wall: base.walls[0] }, reset: vi.fn() });
    const app = {};
    const points = [{ u: 8, v: 12 }, { u: 32, v: 12 }, { u: 32, v: 42 }, { u: 8, v: 42 }];
    session.review.previewCompareMode = 'before';
    tool.commit(app, points);
    expect(tool.reset).toHaveBeenCalledWith(app, expect.stringContaining('Show after'));
    expect(session.store.plan).toBe(base);
    session.review.previewCompareMode = 'after';
    tool.commit(app, points);
    expect(session.store.plan).toBe(base);
    expect(session.review.previewPlan?.cutouts).toHaveLength(1);
    expect(editTarget().undo()).toBe('Preview edit');
    expect(session.review.previewPlan?.cutouts).toHaveLength(0);
    session.dispose();
  });

  it('protects both the finish and material on locked rooms', () => {
    const plan = createEmptyPlan();
    const room = { seed: { x: 0, y: 0 }, finish: 'tile', floorMaterialId: 'existing-material' };
    plan.rooms = [
      RoomSchema.parse({ ...room, id: 'locked', name: 'Locked', locked: true }),
      RoomSchema.parse({ ...room, id: 'unlocked', name: 'Unlocked' }),
    ];
    setFloorLook(plan, WHOLE_FLOOR, 'look-oak');
    expect(plan.settings).toMatchObject({ defaultFloorFinish: 'lvp', defaultFloorMaterialId: 'look-oak' });
    expect(plan.rooms[0]).toMatchObject({ finish: 'tile', floorMaterialId: 'existing-material' });
    // An unlocked room follows the whole floor, now and later.
    expect(plan.rooms[1]?.finish).toBe('none');
    expect(plan.rooms[1]?.floorMaterialId).toBeUndefined();
  });
});

describe('capture storage', () => {
  class MockDirectory {
    readonly dirs = new Map<string, MockDirectory>();
    readonly files = new Map<string, Uint8Array>();

    constructor(private readonly shouldFail: (name: string) => boolean) {}

    async getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<MockDirectory> {
      if (!this.dirs.has(name) && options?.create) this.dirs.set(name, new MockDirectory(this.shouldFail));
      const dir = this.dirs.get(name);
      if (!dir) throw new Error('Missing directory');
      return dir;
    }

    async getFileHandle(name: string) {
      return {
        getFile: async () => new Response(this.files.get(name) as BodyInit | undefined),
        createWritable: async () => ({
          write: async (bytes: Uint8Array) => {
            if (this.shouldFail(name)) throw new Error('quota');
            this.files.set(name, bytes.slice());
          },
          close: async () => {},
          abort: async () => {},
        }),
      };
    }

    async removeEntry(name: string) {
      this.dirs.delete(name);
      this.files.delete(name);
    }
  }

  const metadata = (name: string, hasSplat: boolean): Omit<CaptureMeta, 'storageId'> => ({
    name, importedAt: name, bytes: 10, hasSplat,
    analysis: {} as CaptureMeta['analysis'],
    pose: { x: 4, y: 5, yaw: 1 }, fit: null, up: { axis: 1, sign: 1 },
  });

  it('preserves the prior mesh, splat, and placement if either write or metadata commit fails', async () => {
    const storage = memoryStorage();
    vi.stubGlobal('localStorage', storage);
    let failSplat = false;
    const root = new MockDirectory(name => failSplat && name === 'splat.spz');
    vi.stubGlobal('navigator', { storage: { getDirectory: async () => root } });
    const mesh = Uint8Array.of(1), splat = Uint8Array.of(2);
    const previous = await saveCapture(metadata('first', true), mesh, splat);
    const raw = storage.getItem(CAPTURE_KEY);
    failSplat = true;
    await expect(saveCapture(metadata('second', true), Uint8Array.of(3), Uint8Array.of(4))).rejects.toThrow('quota');
    failSplat = false;
    const rejectedMetadata = vi.spyOn(storage, 'setItem').mockImplementationOnce(() => { throw new Error('quota'); });
    await expect(saveCapture(metadata('second', false), Uint8Array.of(3), null)).rejects.toThrow('quota');
    rejectedMetadata.mockRestore();
    expect(storage.getItem(CAPTURE_KEY)).toBe(raw);
    expect(await loadCaptureMesh()).toEqual(mesh);
    expect(await loadCaptureSplat()).toEqual(splat);
    expect(root.dirs.get('capture')!.dirs.size).toBe(1);
    await saveCapture(metadata('second', false), Uint8Array.of(3), null);
    expect(saveCaptureMeta(previous)).toBe(false);
    expect(await loadCaptureMesh()).toEqual(Uint8Array.of(3));
    expect(await loadCaptureSplat()).toBeNull();
    expect(root.dirs.get('capture')!.dirs.size).toBe(1);
  });

  it('clears capture metadata when private file storage is unavailable', async () => {
    const storage = memoryStorage();
    vi.stubGlobal('localStorage', storage);
    storage.setItem(CAPTURE_KEY, JSON.stringify({ ...metadata('first', false), storageId: 'generation-00000000-0000-4000-8000-000000000000' }));
    vi.stubGlobal('navigator', { storage: { getDirectory: async () => { throw new Error('access denied'); } } });
    expect(loadCaptureMeta()?.name).toBe('first');
    await expect(clearCapture()).resolves.toBeUndefined();
    expect(loadCaptureMeta()).toBeNull();
  });
});
