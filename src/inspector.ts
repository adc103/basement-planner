import { PALETTE } from './ui/palette.js';
import { runProposalAction, singleFurnitureMove, syncFurnitureSelection } from './ui/proposal-actions.js';
import { PanelReveal } from './core/edit-motion.js';
import { reducedMotion } from './ui/motion-preference.js';
import { roomFloor } from './core/flooring.js';
import { panelPointers } from './input/panel-pointer.js';
import { interaction } from './input/interaction-router.js';
import { say } from './app/say.js';
import { SpatialSurfaceSystem } from './ui/spatial-surface-system.js';
import { WorkspaceSystem } from './workspace.js';
import { openRoomKeyboard } from './ui/workspace-keyboard.js';
import { bindTypingKey } from './ui/typing-key.js';
import { regionForFixture, restoreHiddenRegion, saveHiddenRegion } from './core/hidden-regions.js';
import { hiddenRegionStatus } from './plan/diminished-view.js';
import { saveShowPrefs } from './app/show-layers.js';
import { slideWallTo } from './core/slide.js';
import { clampRegionBrightness, CUTOUT_COLORS, CUTOUT_DEFAULT_COLOR } from './core/plan.js';
import { feedback } from './input/feedback.js';
import { RENDER_ORDER } from './plan/surface-style.js';
import {
  duplicateItem,
  centerItemOnWall,
  nearestParallelWall,
  cutoutBounds,
  setCutoutBounds,
  openingLeftIsA, OPENING_END_CLEARANCE, setOpeningGap,
  setOpeningHeight,
  setOpeningSill,
} from './core/ops.js';
import { editTarget } from './app/edit-target.js';
import { isPanelOutOfRange, PanelCompanion, placePanelInFront } from './ui/spatial-panel.js';
import { fixtureFootprint, fixtureMarkers, fixtureSoffits, fixtureTop , objectPreset } from './core/fixtures.js';
import { adjustFixture, deleteFixture, deleteMeasure, updateFixture } from './core/ops.js';
import {
  createSystem,
  DoubleSide,
  Mesh,
  MeshBasicMaterial,
  SphereGeometry,
  Quaternion,
  UIKit,
  UIKitMLAsset,
  Vector3,
  VisibilityState,
  type Entity,
  type Object3D,
} from '@iwsdk/core';
import { RibbonStroke } from './ui/ribbon-stroke.js';
import { planToWorld, worldToPlan } from './core/alignment.js';
import { doorClearances, handlesFor } from './core/handles.js';
import { INCH_M } from './core/units.js';
import { appContext } from './app/context.js';
import { AppState, Selection, Tool } from './app-state-component.js';
import {
  deleteRoom,
  deleteOpening,
  deleteWall,
  flipOpening,
  setOpeningWidth,
  setWallHeight,
  setWallKind,
  wallEnds,
  moveWall,
  deleteCutout,
  setWallRemoved,
  setWallLength,
  setWallThickness,
  wallLength,
  wallClearLength,
} from './core/ops.js';
import { formatLength, parseLength } from './core/units.js';
import { CEILING_TYPES, fixtureMaterialIds, MARKER_TYPES, type HiddenRegion, type Plan } from './core/plan.js';
import { ceilingFor, ceilingSummary } from './core/ceiling.js';
import { needsEgress } from './core/openings.js';
import { spotBeside } from './core/placement.js';
import { DOOR_LOOKS, isCabinet, isPlainModel, fixtureLook, setDoorLook, fixtureParts, goodsLooks, matchingPart, setFixtureLook, setMatchingLook, shinedLook, shineOf, SHINES, type Shine, CEILING_LOOKS, ceilingLook, ceilingTakes, copyCeiling, FLOOR_LOOKS, floorLook, isLibraryLook, ownLooks, setCeilingLook, setFloorLook, setWallLook, turnedLook, WALL_LOOKS, WHOLE_FLOOR, type Look } from './core/finishes.js';
import { MAKE_REALISTIC } from './core/ai-starters.js';
import { FinishPicker } from './ui/finish-picker.js';
import { floorName, MARKER_INFO } from './core/plan2d.js';
import { captureService } from './capture/capture-service.js';
import { availableRoomName, faceAt, findRoomFaces } from './core/rooms.js';
import { ROOM_NAMES } from './tools/rooms-tool.js';

const ROOM_CHIPS = ROOM_NAMES.filter((n) => n !== 'Room');
import { setPanelActive } from './ui/panel-active.js';
import { CURVE_SEGMENTS, writePointerCurve } from './ui/snap-visuals.js';
import { previewStatus } from './capture/preview-status.js';

const DOOR_WIDTHS = [24, 28, 30, 32, 36];
/** How far (radians) the Inspector may open from where you look, toward what it describes. */
/** What a finish goes on. */
type Surface = 'wall' | 'floor' | 'ceiling' | 'item' | 'door';
const FINISH_ROWS = ['fin-parts', 'fin-shine', 'fin-tabs', 'fin-grid', 'fin-hint', 'fin-actions'];
const HINT = 'Point to try it. Tap to use it.';
const MAX_OFF_GAZE = (15 * Math.PI) / 180;
/** Finished thickness (stud plus drywall both sides) for each stud size, inches. */
const THICKNESS = { '2x4': 4.5, '2x6': 6.5 };
const HEIGHT_STEP = 6;

/**
 * Inspector for the selected wall or door, plus the length keypad. Both
 * appear in front of you, slightly right, when something is selected.
 */
/** Resolve only the selected kind; IDs from different collections can overlap. */
/**
 * Which Inspector panel a selection shows. Everything placed in the room is
 * one kind of selection (a fixture); a point fixture shows the pin panel and
 * a soffit its clearance panel.
 */
export function panelKind(plan: Plan, kind: string | null | undefined, id: string): string {
  if (kind !== Selection.Fixture) return kind ?? '';
  const f = plan.fixtures.find((item) => item.id === id);
  return f?.shape === 'point' ? 'pin' : f?.category === 'soffit' ? 'soffit' : 'fixture';
}

export function inspectorLockable(
  plan: Plan,
  kind: string | null | undefined,
  id: string,
): { locked: boolean } | undefined {
  if (kind === Selection.Wall) return plan.walls.find((item) => item.id === id);
  if (kind === Selection.Room) return plan.rooms.find((item) => item.id === id);
  if (kind === Selection.HiddenRegion) return plan.hiddenRegions.find((item) => item.id === id);
  if (kind === Selection.Fixture) return plan.fixtures.find((item) => item.id === id);
  return undefined;
}

export class InspectorSystem extends createSystem({
  app: { required: [AppState] },
}) {
  private panel: Entity | undefined;
  private closeRoomKeyboard?: () => void;
  private deleted: { plan: Plan; kind: string; id: string; expires: number } | null = null;
  private keypad: Entity | undefined;
  private doc: UIKitMLAsset | undefined;
  private kpDoc: UIKitMLAsset | undefined;
  private floorCandidate: string | undefined;
  private sampleAge = 0;
  private sampleOwner = '';
  private shownKey = '';
  private appliedMove?: { plan: Plan; id: string };
  private inspectorPaused = false;
  private detailsOpen = false;
  /** A furniture item's finish choices are open, and the part they are for. */
  private itemFinishOpen = false;
  private itemPart = '';
  /** Seconds left to keep the panel's top edge where it is while its choices open or close. */
  private keepTop = 0;
  private height = 0;
  /** Which of a room's settings shows its choices. */
  /** The room whose ceiling is being measured from its panel. */
  private measuringRoom = '';
  private roomOpen: 'name' | 'floor' | 'ceiling' | '' = '';
  private planVersion = '';
  private lastInfoPlan?: Plan;
  private gapEnds?: ReturnType<typeof wallEnds>;
  private gapFromA = true;
  private readonly gapViewer = { x: 0, y: 0 };

  private updateGapSide(): boolean {
    if (!this.gapEnds) return false;
    this.player.head.getWorldPosition(this.head);
    worldToPlan(appContext().transform, this.head, this.gapViewer);
    const left = openingLeftIsA(this.gapEnds.a, this.gapEnds.b, this.gapViewer, this.gapFromA);
    if (left === this.gapFromA) return false;
    this.gapFromA = left;
    return true;
  }
  /** The selected cut's preview line as last shown. */
  private statusShown = '';
  private typing = false;
  private finishes!: FinishPicker;
  /** The selected wall's finish choices are open. */
  private wallFinishOpen = false;
  private buffer = '';
  private head = new Vector3();
  private quat = new Quaternion();
  private offset = new Vector3();
  private anchor = new Vector3();
  private readonly leaderReveal = new PanelReveal();
  private leader!: Mesh;
  private readonly ribbon = new RibbonStroke(CURVE_SEGMENTS + 1);
  private readonly leaderPoints = Array.from({ length: CURVE_SEGMENTS + 1 }, () => new Vector3());
  private readonly leaderAnchorPosition = new Vector3(Infinity, Infinity, Infinity);
  private readonly leaderPanelDirection = new Vector3(Infinity, Infinity, Infinity);
  private lastLeaderPlan?: Plan;
  private readonly anchorTransform = new Vector3(Infinity, Infinity, Infinity);
  private leaderDot!: Mesh;
  private panelDot!: Mesh;
  private readonly leaderPositions = new Float32Array(CURVE_SEGMENTS * 6);
  private readonly leaderPanelPosition = new Vector3(Infinity, Infinity, Infinity);
  private readonly leaderStart = new Vector3();
  private readonly leaderDirection = new Vector3();

  init(): void {
    const material = new MeshBasicMaterial({ color: 0x9eeaff, side: DoubleSide, depthTest: false, depthWrite: false });
    this.leader = new Mesh(this.ribbon.geometry, material);
    this.leader.name = 'InspectorLeader';
    this.leader.renderOrder = RENDER_ORDER.inspectorLeader;
    this.leader.frustumCulled = false;
    this.leader.visible = false;
    const dots = new SphereGeometry(0.012, 12, 8);
    this.leaderDot = new Mesh(dots, material);
    this.leaderDot.name = 'InspectorLeaderAnchor';
    this.panelDot = new Mesh(dots, material);
    this.leaderDot.renderOrder = this.panelDot.renderOrder = RENDER_ORDER.inspectorLeader;
    this.leaderDot.frustumCulled = this.panelDot.frustumCulled = false;
    this.leader.add(this.leaderDot, this.panelDot);
    this.world.createTransformEntity(this.leader);
    this.cleanupFuncs.push(() => {
      this.closeRoomKeyboard?.();
      this.ribbon.dispose();
      dots.dispose();
      material.dispose();
    });
    this.panel = this.world.getSceneEntity('inspector');
    this.keypad = this.world.getSceneEntity('keypad');
    this.doc = this.world.getSceneObject<UIKitMLAsset>('inspector');
    this.kpDoc = this.world.getSceneObject<UIKitMLAsset>('keypad');
    setPanelActive(this.panel, false);
    setPanelActive(this.keypad, false);

    const on = (doc: UIKitMLAsset | undefined, id: string, fn: () => void) => {
      const el = doc?.getElementById(id);
      const click = () => {
        feedback.unlock();
        fn();
      };
      el?.addEventListener('click', click);
      this.cleanupFuncs.push(() => el?.removeEventListener('click', click));
    };
    const edit = (label: string, fn: (id: string) => void) => () => {
      const app = this.app();
      const id = app?.getValue(AppState, 'selectedId');
      if (app && id) {
        if (inspectorLockable(editTarget().plan, app.getValue(AppState, 'selectedKind'), id)?.locked)
          return say(this.app(), 'Unlock the selected item first.');
        fn(id);
      }
      this.planVersion = '';
      this.lastLeaderPlan = undefined;
    };
    const store = editTarget;
    for (const side of ['before', 'after'] as const)
      on(this.doc, 'insp-move-' + side, () => {
        const app = this.app();
        if (app && this.selectedMove(app.getValue(AppState, 'selectedKind'), app.getValue(AppState, 'selectedId')))
          runProposalAction(app, 'compare', side);
      });
    for (const action of ['apply', 'discard'] as const)
      on(this.doc, 'insp-move-' + action, () => {
        const app = this.app();
        const move = app && this.selectedMove(app.getValue(AppState, 'selectedKind'), app.getValue(AppState, 'selectedId'));
        if (!app || !move) return;
        const {store} = appContext().session, before = store.plan;
        runProposalAction(app, action);
        if (action === 'apply' && before !== store.plan)
          this.appliedMove = {plan: store.plan, id: move.resultId};
      });
    on(this.doc, 'insp-undo-move', () => {
      const app = this.app(), {store, review} = appContext().session;
      if (!app || review.isCurrent(store.plan) || this.appliedMove?.plan !== store.plan ||
          this.appliedMove.id !== app.getValue(AppState, 'selectedId')) return;
      const before = store.plan;
      this.appliedMove = undefined;
      if (editTarget().undo()) {
        syncFurnitureSelection(app, before, store.plan);
        say(app, 'Move undone.');
      }
    });
    on(this.doc, 'insp-lock', () => {
      const app = this.app(),
        id = app?.getValue(AppState, 'selectedId');
      if (!app || !id) return;
      const kind = app.getValue(AppState, 'selectedKind');
      const locked = inspectorLockable(store().plan, kind, id)?.locked;
      if (locked === undefined) return;
      const changed = store().edit(locked ? 'Unlock item' : 'Lock item', (draft) => {
        const item = inspectorLockable(draft, kind, id);
        if (!item) return false;
        item.locked = !locked;
        return true;
      });
      say(
        this.app(),
        changed
          ? locked
            ? 'Item unlocked.'
            : 'Item locked.'
          : 'Apply or discard the preview before changing this lock.',
      );
      if (changed) this.planVersion = '';
    });
    on(this.doc, 'insp-hide-real', () => {
      const app = this.app(),
        id = app?.getValue(AppState, 'selectedId');
      if (!app || !id) return;
      const plan = store().plan,
        fixture = plan.fixtures.find((f) => f.id === id);
      if (!fixture) return;
      const region = regionForFixture(plan, fixture);
      if (!region) return;
      if (!plan.hiddenRegions.some(r => r.id === region.id)) {
        const changed = store().edit('Hide real object', draft => { saveHiddenRegion(draft, region); return true; });
        if (!changed) {
          say(app, 'Switch to After to edit the preview.', 'error');
          return;
        }
        const { store: committed, review } = appContext().session;
        say(app, review.isEditingPreview(committed.plan)
          ? 'Object hidden in the preview. Apply to keep it.'
          : 'Object hidden. Undo shows it again.', 'done');
      }
      app.setValue(AppState, 'showHiddenRegions', true);
      saveShowPrefs(app);
      this.select(app, Selection.HiddenRegion, region.id);
    });
    const editHidden = (label: string, change: (r: HiddenRegion) => void) => {
      const id = this.app()?.getValue(AppState, 'selectedId');
      if (id)
        store().edit(label, (d) => {
          const r = d.hiddenRegions.find((r) => r.id === id);
          if (r && !r.locked) change(r);
        });
    };
    for (const field of ['width', 'depth', 'height', 'z'] as const)
      on(this.doc, 'insp-hidden-' + field, () => this.openDimension('hidden-' + field));
    for (const [button, step] of [['less', -1], ['more', 1]] as const) {
      on(this.doc, 'insp-hidden-z-' + button, () =>
        editHidden('Raise hidden area', (r) => {
          r.z = Math.max(0, Math.min(24000, r.z + step * 6));
        }),
      );
      on(this.doc, 'insp-hidden-turn-' + button, () =>
        editHidden('Turn hidden area', (r) => {
          // To the next 15 degrees, so a box that follows a real wall can still be squared up.
          const at = (r.yaw * 12) / Math.PI;
          r.yaw = (((step > 0 ? Math.floor(at + 1.001) : Math.ceil(at - 1.001)) * Math.PI) / 12) % (2 * Math.PI);
        }),
      );
    }
    for (const mode of ['auto', 'planned', 'ghost'] as const)
      on(this.doc, 'insp-hidden-mode-' + mode, () =>
        editHidden('Change what a hidden area shows', (r) => {
          r.mode = mode;
        }),
      );
    for (const delta of [-0.15, 0.15])
      on(this.doc, 'insp-hidden-brightness-' + (delta < 0 ? 'less' : 'more'), () => {
        const id = this.app()?.getValue(AppState, 'selectedId');
        if (!id) return;
        store().edit('Adjust hidden area brightness', (draft) => {
          const region = draft.hiddenRegions.find((item) => item.id === id);
          if (region && !region.locked)
            region.brightness = clampRegionBrightness(Math.round((region.brightness + delta) * 100) / 100);
        });
      });
    on(this.doc, 'insp-hidden-restore', () => {
      const app = this.app(),
        id = app?.getValue(AppState, 'selectedId');
      if (!app || !id) return;
      const region = store().plan.hiddenRegions.find((r) => r.id === id);
      if (!region || region.locked) return;
      if (!store().edit('Show real object', draft => { restoreHiddenRegion(draft, id); return true; })) {
        say(app, 'Switch to After to edit the preview.', 'error');
        return;
      }
      const fixture = region.fixtureId && store().plan.fixtures.find((f) => f.id === region.fixtureId);
      this.select(app, fixture ? Selection.Fixture : Selection.None, fixture ? fixture.id : '');
      const { store: committed, review } = appContext().session;
      say(app, review.isEditingPreview(committed.plan)
        ? 'Real object shown in the preview. Apply to keep it.'
        : 'Showing the real object. Undo hides it again.', 'done');
    });
    on(this.doc, 'insp-duplicate', () => {
      const app = this.app(),
        id = app?.getValue(AppState, 'selectedId'),
        kind = app?.getValue(AppState, 'selectedKind');
      if (!app || !id || !kind || !['door', 'cutout', 'fixture'].includes(kind)) return;
      const copy = store().edit('Duplicate', (d) => {
        const from = store().plan.fixtures.find((f) => f.id === id);
        // Cabinets make a run; anything else gets room to breathe.
        const spot = kind === 'fixture' && from ? spotBeside(store().plan, from, isCabinet(store().plan, from) && objectPreset(from.assetId)?.group !== 'bedroom' ? 0 : 6) : null;
        const made = duplicateItem(d, kind as Parameters<typeof duplicateItem>[1], id);
        if (made && spot) updateFixture(d, made, spot);
        return made;
      });
      if (typeof copy === 'string') {
        this.select(app, kind as (typeof Selection)[keyof typeof Selection], copy);
        say(this.app(), 'Duplicated.', 'done');
      } else say(this.app(), 'No free space for a duplicate.', 'error');
    });
    const centerOnWall = () => {
      const app = this.app(),
        id = app?.getValue(AppState, 'selectedId'),
        kind = app?.getValue(AppState, 'selectedKind');
      if (
        id &&
        kind &&
        store().edit('Center on wall', (d) => centerItemOnWall(d, kind as Parameters<typeof centerItemOnWall>[1], id))
      ) {
        say(this.app(), 'Centered on wall.', 'done');
      } else say(this.app(), 'Cannot center this item.', 'error');
    };
    on(this.doc, 'insp-center-wall', centerOnWall);
    on(this.doc, 'door-center', centerOnWall);
    on(this.doc, 'insp-ask-ai', () => {
      const app = this.app();
      if (app) this.world.getSystem(WorkspaceSystem)?.openFromInspector(app);
    });
    on(this.doc, 'insp-realistic', () => {
      const app = this.app();
      if (app) this.world.getSystem(WorkspaceSystem)?.askNow(app, MAKE_REALISTIC);
    });
    on(this.doc, 'wall-space', () => this.openDimension('wall-space'));

    on(
      this.doc,
      'cutout-color',
      edit('Cutout color', (id) => {
        store().edit('Cutout color', (d) => {
          const c = d.cutouts.find((x) => x.id === id);
          if (!c || c.locked) return;
          const index = CUTOUT_COLORS.findIndex((color) => color === (c.color ?? CUTOUT_DEFAULT_COLOR));
          c.color = CUTOUT_COLORS[(index + 1) % CUTOUT_COLORS.length];
        });
      }),
    );
    on(this.doc, 'wall-length', () => this.openKeypad('length'));
    on(this.doc, 'wall-thick', () => this.openKeypad('thickness'));
    on(this.doc, 'wall-move', () => this.openKeypad('move'));
    // Actions that place something on this wall: straight into placing it.
    const placeOn = (tool: string, hint: string) => () => {
      const app = this.app();
      if (!app) return;
      app.setValue(AppState, 'selectedKind', Selection.None);
      app.setValue(AppState, 'tool', tool);
      say(this.app(), hint);
    };
    on(
      this.doc,
      'wall-add-door',
      placeOn(Tool.Doors, 'Point at the spot on the wall and pinch to add the door. Done (on the menu) when finished.'),
    );
    const startCutout = placeOn(
      Tool.Cutout,
      'Pinch two corners of the hole on the wall. Done (on the menu) when finished.',
    );
    on(this.doc, 'wall-cutout', () => {
      const app = this.app();
      if (app?.getValue(AppState, 'selectedKind') !== Selection.Wall) return;
      const wall = store().plan.walls.find((w) => w.id === app.getValue(AppState, 'selectedId'));
      if (wall?.kind === 'existing' && !wall.demolish) startCutout();
    });
    on(
      this.doc,
      'wall-lower',
      edit('Lower wall', (id) => {
        const w = store().plan.walls.find((x) => x.id === id);
        if (w && w.height - HEIGHT_STEP >= 24)
          store().edit('Wall height', (d) => setWallHeight(d, id, w.height - HEIGHT_STEP));
      }),
    );
    on(
      this.doc,
      'wall-higher',
      edit('Raise wall', (id) => {
        const w = store().plan.walls.find((x) => x.id === id);
        if (w) store().edit('Wall height', (d) => setWallHeight(d, id, w.height + HEIGHT_STEP));
      }),
    );
    on(
      this.doc,
      'wall-remove',
      edit('Remove wall', (id) => {
        const w = store().plan.walls.find((x) => x.id === id);
        if (!w) return;
        store().edit(w.demolish ? 'Keep wall' : 'Remove wall', (d) => setWallRemoved(d, id, !w.demolish));
        say(this.app(), w.demolish ? 'Kept.' : this.seeThroughHint('Marked to remove.', w.id));
      }),
    );
    on(
      this.doc,
      'door-kind',
      edit('Door kind', (id) => {
        const o = store().plan.openings.find((x) => x.id === id);
        if (!o) return;
        store().edit('Door kind', (d) => {
          const x = d.openings.find((y) => y.id === id);
          if (x) x.kind = x.kind === 'new' ? 'existing' : 'new';
        });
        say(
          this.app(),
          o.kind === 'new' ? 'Marked as already there.' : this.seeThroughHint('Marked as a new cut.', o.id),
        );
      }),
    );
    on(
      this.doc,
      'wall-studs',
      edit('Stud size', (id) => {
        const w = store().plan.walls.find((x) => x.id === id);
        if (!w || w.kind === 'existing') return;
        const next = w.framing.studSize === '2x4' ? '2x6' : '2x4';
        store().edit(`Make ${next}`, (d) => setWallThickness(d, id, THICKNESS[next]));
      }),
    );
    on(
      this.doc,
      'wall-kind',
      edit('Wall kind', (id) => {
        const w = store().plan.walls.find((x) => x.id === id);
        if (w)
          store().edit(w.kind === 'new' ? 'Mark wall real' : 'Mark wall planned', (d) =>
            setWallKind(d, id, w.kind === 'new' ? 'existing' : 'new'),
          );
      }),
    );
    on(this.doc, 'gap-left', () => this.openDimension('gap-left'));
    on(this.doc, 'gap-right', () => this.openDimension('gap-right'));
    on(this.doc, 'door-width', () => this.openDimension('door-width'));
    on(this.doc, 'door-height-val', () => this.openDimension('door-height'));
    on(this.doc, 'door-sill-val', () => this.openDimension('door-sill'));
    for (const step of [-2, 2])
      on(
        this.doc,
        step < 0 ? 'door-width-less' : 'door-width-more',
        edit('Door width', (id) => {
          const o = store().plan.openings.find((x) => x.id === id);
          if (o && !store().edit('Door width', (d) => setOpeningWidth(d, id, o.width + step)))
            say(this.app(), "That width doesn't fit.");
        }),
      );
    on(this.doc, 'wall-height-val', () => this.openDimension('wall-height'));
    for (const field of ['width', 'height', 'sill'])
      on(this.doc, 'cut-' + field + '-val', () => this.openDimension('cut-' + field));
    on(this.doc, 'ceiling-height-val', () => this.openDimension('ceiling'));
    on(this.doc, 'pin-elev-val', () => this.openDimension('fixture-z'));
    on(
      this.doc,
      'door-flip',
      edit('Swap hinge', (id) => store().edit('Swap hinge', (d) => flipOpening(d, id, 'hinge'))),
    );
    on(
      this.doc,
      'door-swing',
      edit('Reverse swing', (id) => store().edit('Reverse swing', (d) => flipOpening(d, id, 'swing'))),
    );
    for (const look of ['panel', 'flat', 'glass'] as const)
      on(this.doc, `door-look-${look}`, edit('Door style', (id) => {
        store().edit('Door style', (d) => {
          const o = d.openings.find((x) => x.id === id);
          if (o) o.look = look;
        });
      }));
    on(
      this.doc,
      'door-type',
      edit('Door type', (id) => {
        store().edit('Door type', (d) => {
          const o = d.openings.find((x) => x.id === id);
          if (!o) return;
          o.type = o.type === 'door' ? 'opening' : 'door';
          if (o.type === 'door') o.sill = 0;
        });
      }),
    );
    // Room name and floor are one tap each from a set of chips (no cycling).
    on(
      this.doc,
      'rn-custom',
      edit('Name room', (id) => {
        const room = store().plan.rooms.find((item) => item.id === id);
        const anchor = this.panel?.object3D;
        if (!room || !anchor || this.closeRoomKeyboard) return;
        this.closeRoomKeyboard = openRoomKeyboard(
          anchor,
          room.name,
          (value) => {
            const name = availableRoomName(store().plan.rooms, value, id);
            if (!name) {
              say(this.app(), 'Enter a room name before saving.');
              return false;
            }
            return (
              store().edit('Rename room', (draft) => {
                const item = draft.rooms.find((candidate) => candidate.id === id);
                if (!item || item.locked) return false;
                item.name = name;
                return true;
              }) === true
            );
          },
          () => {
            this.closeRoomKeyboard = undefined;
          },
        );
      }),
    );
    for (const part of ['name', 'floor', 'ceiling'] as const)
      on(this.doc, `room-${part}-open`, () => {
        this.roomOpen = this.roomOpen === part ? '' : part;
        this.keepTop = 0.5;
        this.planVersion = '';
      });
    // From the ceiling you want to the one measurement it needs, and back here with it in place.
    on(this.doc, 'ceil-measure', () => {
      const app = this.app();
      if (!app) return;
      this.measuringRoom = app.getValue(AppState, 'selectedId') ?? '';
      app.setValue(AppState, 'tool', Tool.Ceiling);
      say(app, 'Point up at a joist or the ceiling and pinch.');
    });
    ROOM_CHIPS.forEach((name, i) => {
      on(
        this.doc,
        `rn-${i}`,
        edit('Rename room', (id) => {
          const label = availableRoomName(store().plan.rooms, name, id);
          store().edit('Rename room', (d) => {
            const room = d.rooms.find((x) => x.id === id);
            if (room) room.name = label;
          });
          this.roomOpen = '';
          this.keepTop = 0.5;
        }),
      );
    });
    this.cleanupFuncs.push(() => {
      const app = this.app();
      if (app) this.clearSample(app);
    });
    this.finishes = new FinishPicker(this.doc);
    this.cleanupFuncs.push(() => this.finishes.dispose());
    for (let i = 0; i < 5; i++)
      on(this.doc, `fin-tab-${i}`, () => {
        this.finishes.openTab(i);
        this.keepTop = 0.5;
        this.planVersion = '';
      });
    for (let i = 0; i < 9; i++)
      on(this.doc, `fin-${i}`, edit('Finish', (id) => {
        const look = this.finishes.look(i);
        if (look) this.setFinish(id, look.id);
      }));
    on(this.doc, 'fin-clear', edit('Remove finish', (id) => this.setFinish(id, null)));
    on(this.doc, 'fin-all', edit('Finish everywhere', (id) => {
      const app = this.app(), surface = this.surface(), look = this.finishOf(store().plan, surface, id);
      if (!app || (!look && surface !== 'ceiling')) return;
      const type = this.ceilingType(store().plan, id);
      store().edit('Finish everywhere', (d) => (surface === 'item' ? setMatchingLook(d, this.part(d, id)?.id ?? '', look!.id) : surface === 'door' ? setDoorLook(d, null, look!.id) : surface === 'ceiling' ? copyCeiling(d, id, type)
        : surface === 'wall' ? setWallLook(d, null, look!.id) : setFloorLook(d, WHOLE_FLOOR, look!.id)));
      say(app, surface === 'item' ? 'Used on all of them.' : surface === 'door' ? 'Used on every planned door.' : surface === 'wall' ? 'Used on every planned wall.' : 'Used in every room.', 'done');
    }));
    on(this.doc, 'fin-turn', edit('Turn finish', (id) => {
      const look = this.finishOf(store().plan, this.surface(), id);
      if (!look) return;
      if (isLibraryLook(look.id)) return this.setFinish(id, turnedLook(look.id));
      if (this.materialLocked(store().plan, look.id)) return say(this.app(), 'Something locked uses this finish. Unlock it first.');
      store().edit('Turn finish', (d) => {
        const m = d.materials[look.id];
        if (m) m.rotationDeg = (((m.rotationDeg + 90) % 360) + 360) % 360;
      });
    }));
    on(this.doc, 'fin-describe', () => {
      const app = this.app();
      if (app) this.world.getSystem(WorkspaceSystem)?.openFromInspector(app,
        { door: 'Finish this door in ', item: 'Finish this in ', wall: 'Finish this wall with ', ceiling: 'Make the ceiling in this room ', floor: app.getValue(AppState, 'selectedKind') === Selection.Floor ? 'Make the whole floor ' : 'Make the floor in this room ' }[this.surface()]);
    });
    on(this.doc, 'item-finish-open', () => {
      this.itemFinishOpen = !this.itemFinishOpen;
      this.keepTop = 0.5;
      this.planVersion = '';
    });
    for (let i = 0; i < 5; i++)
      on(this.doc, `fin-part-${i}`, edit('Finish part', (id) => {
        this.itemPart = this.parts(store().plan, id)[i]?.id ?? '';
        this.keepTop = 0.5;
      }));
    for (const shine of Object.keys(SHINES) as Shine[])
      on(this.doc, `fin-shine-${shine}`, edit('Finish shine', (id) => {
        const look = this.finishOf(store().plan, this.surface(), id);
        if (look && isLibraryLook(look.id)) this.setFinish(id, shinedLook(look.id, shine));
      }));
    on(this.doc, 'wall-finish-open', () => {
      this.wallFinishOpen = !this.wallFinishOpen;
      this.keepTop = 0.5;
      this.planVersion = '';
    });
    for (const t of CEILING_TYPES) {
      on(
        this.doc,
        `rc-${t}`,
        edit('Room ceiling', (id) => {
          store().edit('Room ceiling', (d) => {
            const room = d.rooms.find((x) => x.id === id);
            if (!room) return;
            room.ceilingType = t;
            const look = ceilingLook(d, room);
            if (look && !ceilingTakes(t, look.id)) setCeilingLook(d, id, null);
            room.ceilingHeight = null; // back to the height worked out from the joists and ducts
          });
          if (store().plan.settings.joistHeight === null && t !== 'open')
            say(this.app(), 'Tap Measure the ceiling to see it in place.');
        }),
      );
    }
    const nudgeCeiling = (by: number) =>
      edit('Ceiling height', (id) => {
        const plan = store().plan;
        const r = plan.rooms.find((x) => x.id === id);
        if (!r) return;
        const c = ceilingFor(plan, r, faceAt(findRoomFaces(plan), r.seed)?.outline ?? null);
        if (c.height === null)
          return say(this.app(), 'Tap Measure the ceiling first.');
        if (by < 0 && c.height <= 60) return say(this.app(), 'A ceiling cannot be lowered below 60 inches.');
        const next = by < 0 ? Math.max(60, c.height + by) : c.height + by;
        const joists = plan.settings.joistHeight;
        if (joists !== null && next > joists) return say(this.app(), 'A ceiling cannot go above the joists.');
        store().edit('Ceiling height', (d) => {
          const room = d.rooms.find((x) => x.id === id);
          if (room) room.ceilingHeight = next;
        });
      });
    on(this.doc, 'rc-lower', nudgeCeiling(-1));
    on(this.doc, 'rc-higher', nudgeCeiling(1));
    on(this.doc, 'insp-delete', () => {
      const app = this.app();
      if (!app) return;
      const id = app.getValue(AppState, 'selectedId') ?? '';
      const kind = app.getValue(AppState, 'selectedKind');
      const before = store().plan;
      if (inspectorLockable(before, kind, id)?.locked) return say(this.app(), 'Unlock the selected item first.');
      const opening = before.openings.find((item) => kind === Selection.Door && item.id === id);
      const cutout = before.cutouts.find((item) => kind === Selection.Cutout && item.id === id);
      if (
        opening?.locked ||
        cutout?.locked ||
        before.walls.some((wall) => wall.locked && wall.id === (opening?.wallId ?? cutout?.wallId))
      )
        return say(this.app(), 'Unlock the wall or opening before deleting it.');
      if (kind === Selection.Measure) store().edit('Delete measurement', (d) => deleteMeasure(d, id));
      if (kind === Selection.Fixture)
        store().edit(
          `Delete ${panelKind(store().plan, kind, id) === 'fixture' ? 'fixture' : panelKind(store().plan, kind, id)}`,
          (d) => deleteFixture(d, id),
        );
      if (kind === Selection.Wall) store().edit('Delete wall', (d) => deleteWall(d, id));
      if (kind === Selection.Door) store().edit('Delete door', (d) => deleteOpening(d, id));
      if (kind === Selection.Room) store().edit('Remove room name', (d) => deleteRoom(d, id));
      if (kind === Selection.Cutout) store().edit('Delete cut-out', (d) => deleteCutout(d, id));
      if (before === store().plan || !kind) return;
      this.deleted = { plan: store().plan, kind, id, expires: performance.now() + 6000 };
      this.select(app, Selection.None, '');
      say(this.app(), 'Deleted.', 'deleted');
    });
    on(this.doc, 'insp-dismiss-delete', () => {
      this.deleted = null;
    });
    on(this.doc, 'insp-undo-delete', () => {
      const app = this.app();
      const deleted = this.deleted;
      this.deleted = null;
      if (!app || !deleted || deleted.plan !== store().plan) return;
      store().undo();
      this.select(app, deleted.kind as (typeof Selection)[keyof typeof Selection], deleted.id);
      say(this.app(), 'Restored.');
    });
    on(this.doc, 'pin-type', () => {
      const id = this.app()?.getValue(AppState, 'selectedId');
      if (!id) return;
      store().edit('Change pin type', (d) => {
        const pin = fixtureMarkers(d).find((f) => f.id === id);
        if (pin)
          updateFixture(d, id, { category: MARKER_TYPES[(MARKER_TYPES.indexOf(pin.type) + 1) % MARKER_TYPES.length]! });
      });
    });
    const toggleDetails = () => {
      this.detailsOpen = !this.detailsOpen;
      this.keepTop = 0.5;
      this.planVersion = '';
    };
    on(this.doc, 'fixture-details', toggleDetails);
    on(this.doc, 'structure-details', toggleDetails);
    for (const [button, degrees] of [['quick-rotate', 90], ['fixture-reverse', -45], ['fixture-rotate', 45], ['fixture-quarter', 90]] as const) {
      on(this.doc, button, edit('Rotate fixture', (id) => {
        const fixture = store().plan.fixtures.find((f) => f.id === id);
        if (fixture?.shape !== 'box' || fixture.category === 'soffit' || fixture.locked) return;
        const yaw = fixture.yaw + degrees * Math.PI / 180;
        store().edit('Rotate fixture', (draft) => adjustFixture(draft, id, { yaw }));
      }));
    }
    on(
      this.doc,
      'fixture-kind',
      edit('Fixture phase', (id) => {
        store().edit('Fixture phase', (d) => {
          const f = d.fixtures.find((item) => item.id === id);
          if (f) updateFixture(d, id, { kind: f.kind === 'real' ? 'new' : 'real' });
        });
      }),
    );
    on(this.doc, 'fixture-swap', edit('Swap', (id) => {
      const app = this.app();
      if (!app) return;
      app.setValue(AppState, 'swapFixture', id);
      say(app, 'Look at your wrist menu and pick what to put in its place.');
    }));
    for (const field of ['width', 'depth', 'height', 'z'] as const) {
      if (field !== 'z') on(this.doc, `quick-${field}`, () => this.openDimension('fixture-' + field));
      on(this.doc, `fixture-${field === 'z' ? 'elev' : field}-val`, () => this.openDimension('fixture-' + field));
      for (const [name, step] of [
        ['less', -1],
        ['more', 1],
      ] as const) {
        on(
          this.doc,
          `fixture-${field}-${name}`,
          edit('Resize fixture', (id) => {
            store().edit('Resize fixture', (d) => {
              const f = d.fixtures.find((item) => item.id === id);
              if (!f) return;
              const value = field === 'height' ? fixtureTop(d, f) - f.z : f[field];
              const next = Math.max(field === 'z' ? 0 : 0.25, value + step);
              adjustFixture(d, id, { [field]: next });
            });
          }),
        );
      }
    }
    on(this.doc, 'soffit-elev-val', () => this.openDimension('soffit-elev'));
    for (const [name, step] of [
      ['less', -1],
      ['more', 1],
    ] as const) {
      on(
        this.doc,
        'soffit-elev-' + name,
        edit('Soffit clearance', (id) => {
          const plan = store().plan;
          const f = plan.fixtures.find((item) => item.id === id);
          if (!f) return;
          const top = plan.settings.joistHeight ?? plan.settings.wallHeight;
          const z = f.z + step;
          if (z <= 0 || z > top - 1) return say(this.app(), 'Clearance must be below the joists.');
          store().edit('Soffit clearance', (d) => updateFixture(d, id, { z }));
        }),
      );
    }
    on(this.doc, 'insp-close', () => {
      const app = this.app();
      if (app) this.select(app, Selection.None, '');
    });

    // Keypad keys.
    const keys: [string, string][] = [
      ['k0', '0'],
      ['k1', '1'],
      ['k2', '2'],
      ['k3', '3'],
      ['k4', '4'],
      ['k5', '5'],
      ['k6', '6'],
      ['k7', '7'],
      ['k8', '8'],
      ['k9', '9'],
      ['kft', "'"],
      ['kin', '"'],
      ['kslash', '/'],
      ['kspace', ' '],
      ['kdecimal', '.'],
    ];
    const key = (id: string, action: () => void) =>
      this.cleanupFuncs.push(bindTypingKey(this.kpDoc?.getElementById(id), () => this.typing, action));
    for (const [id, text] of keys) key(id, () => this.type(text));
    key('kback', () => {
      this.buffer = this.buffer.trimEnd().slice(0, -1);
      this.showBuffer();
    });
    on(this.kpDoc, 'kcancel', () => this.closeKeypad());
    key('kflip', () => {
      this.moveToward = !this.moveToward;
      this.kpDoc
        ?.getElementById<UIKit.Text>('kflip-label')
        ?.setProperties({ text: this.moveToward ? 'Toward me' : 'Away from me' });
    });
    on(this.kpDoc, 'kok', () => this.commitKeypad());
  }

  private app(): Entity | undefined {
    return this.queries.app.entities.values().next().value;
  }

  /** What the finish choices are for right now. */
  private surface(kind = this.app()?.getValue(AppState, 'selectedKind')): Surface {
    return kind === Selection.Fixture ? 'item' : kind === Selection.Door ? 'door' : kind === Selection.Wall ? 'wall' : kind === Selection.Room && this.roomOpen === 'ceiling' ? 'ceiling' : 'floor';
  }
  /** The parts of the selected item that can be finished, and the one being finished. */
  private parts(plan: Plan, id: string) {
    const f = plan.fixtures.find((x) => x.id === id);
    return f ? fixtureParts(plan, f) : [];
  }
  private part(plan: Plan, id: string) {
    const parts = this.parts(plan, id);
    return parts.find((p) => p.id === this.itemPart) ?? parts[0];
  }
  private ceilingType(plan: Plan, id: string) {
    const room = plan.rooms.find((r) => r.id === id);
    return room?.ceilingType ?? plan.settings.ceilingType;
  }
  /** The finish on the selected room's floor or ceiling, the whole floor or a wall. */
  private finishOf(plan: Plan, surface: Surface, id: string): Look | undefined {
    if (surface === 'item') return fixtureLook(plan, plan.fixtures.find((f) => f.id === id), this.part(plan, id));
    if (surface === 'door') {
      const door = plan.openings.find((o) => o.id === id), own = door?.materialId ? plan.materials[door.materialId] : undefined;
      return own && { id: door!.materialId!, material: own };
    }
    if (surface === 'wall') {
      const wall = plan.walls.find((w) => w.id === id);
      const own = wall?.materialId ? plan.materials[wall.materialId] : undefined;
      return own && { id: wall!.materialId!, material: own };
    }
    const room = plan.rooms.find((r) => r.id === id);
    return surface === 'ceiling' ? ceilingLook(plan, room) : floorLook(plan, roomFloor(plan.settings, room));
  }

  private setFinish(id: string, look: string | null): void {
    const app = this.app();
    if (!app) return;
    const surface = this.surface(), part = this.part(editTarget().plan, id)?.id ?? null;
    const put = {
      wall: setWallLook, floor: setFloorLook, ceiling: setCeilingLook, door: setDoorLook,
      item: (d: Plan, target: string, to: string | null) => setFixtureLook(d, target, part, to),
    }[surface];
    this.clearSample(app);
    editTarget().edit(look ? 'Change finish' : 'Remove finish', (d) => put(d, id, look));
    // What you just picked should show even if floors or ceilings were switched off.
    const layer = surface === 'floor' ? 'showFloorFinishes' : surface === 'ceiling' ? 'showCeilings' : null;
    if (layer && look && !app.getValue(AppState, layer)) {
      app.setValue(AppState, layer, true);
      saveShowPrefs(app);
    }
    if (surface === 'ceiling' && look && this.ceilingType(editTarget().plan, id) === 'open' && !this.world.session?.enabledFeatures?.includes('depth-sensing'))
      say(app, 'This headset session has no depth data, so paint on the joists cannot show.');
    feedback.emit('commit');
  }

  /** Draw the finish buttons for what is selected. */
  /** The finish rows that have something in them now (set by showFinishes). */
  private finishRows: string[] = FINISH_ROWS;

  private showFinishes(plan: Plan, kind: string, id: string, locked: boolean): void {
    const surface = this.surface(kind), room = plan.rooms.find((r) => r.id === id), type = this.ceilingType(plan, id), look = this.finishOf(plan, surface, id);
    const chosen = surface !== 'floor' ? !!look : room ? room.finish !== 'none' || !!room.floorMaterialId
      : plan.settings.defaultFloorFinish !== 'none' || !!plan.settings.defaultFloorMaterialId;
    const item = plan.fixtures.find((f) => f.id === id), part = surface === 'item' ? this.part(plan, id) : undefined;
    const looks = { door: DOOR_LOOKS, wall: WALL_LOOKS, floor: FLOOR_LOOKS, ceiling: CEILING_LOOKS[type], item: item?.category === 'soffit' ? CEILING_LOOKS.drywall : goodsLooks(!!part?.cloth) }[surface];
    this.finishes.show(`${kind}:${id}:${surface}:${surface === 'ceiling' ? type : part?.id ?? ''}`, looks, ownLooks(plan), look, {
      all: kind === Selection.Floor ? '' : surface === 'item' ? (item && look ? matchingPart(plan, item, part) : '') : surface === 'door' ? 'Use on every door' : surface === 'wall' ? 'Use on every wall' : 'Use in every room',
      hint: locked ? 'Locked' : surface === 'floor' ? HINT : 'Tap to use it.', locked, chosen, plain: surface === 'ceiling',
    });
    const parts = surface === 'item' ? this.parts(plan, id) : [];
    const set = (el: string, on: boolean, chosenNow = false) =>
      this.doc?.getElementById(el)?.setProperties({ display: on ? 'flex' : 'none', variant: chosenNow ? 'primary' : 'secondary', disabled: locked } as never);
    for (let i = 0; i < 5; i++) {
      set(`fin-part-${i}`, parts.length > 1 && !!parts[i], !!part && parts[i]?.id === part.id);
      if (parts[i]) this.doc?.getElementById<UIKit.Text>(`fin-part-${i}-label`)?.setProperties({ text: parts[i]!.label });
    }
    // Yours keep the shine they were made with.
    const shines = (surface === 'item' || surface === 'door') && !!look && isLibraryLook(look.id);
    this.finishRows = FINISH_ROWS.filter((row) => row === 'fin-parts' ? parts.length > 1 : row === 'fin-shine' ? shines : true);
    for (const shine of Object.keys(SHINES) as Shine[])
      set(`fin-shine-${shine}`, shines, !!look && shineOf(look.material) === shine);
  }

  private clearSample(app: Entity): void {
    if (!app.getValue(AppState, 'floorPreviewRoom')) return;
    app.setValue(AppState, 'floorPreviewRoom', '');
    app.setValue(AppState, 'floorPreviewFinish', '');
    this.finishes.hint(HINT);
  }

  /** Use the router's accepted hit, including children of the button. A
   * brief dwell avoids rebuilding floors while crossing the swatch grid. */
  private sampleFloor(app: Entity, id: string, delta: number): void {
    const hit = panelPointers.hits.right;
    const look = id && hit.owner?.id === 'inspector' && !interaction.gripPanel ? this.finishes.lookAt(hit.target) : undefined;
    if (look?.id !== this.floorCandidate || id !== this.sampleOwner) {
      this.clearSample(app);
      this.sampleOwner = id;
      this.floorCandidate = look?.id;
      this.sampleAge = 0;
    }
    if (!look || this.sampleAge >= .14) return;
    this.sampleAge += delta;
    if (this.sampleAge < .14) return;
    const plan = editTarget().plan, room = plan.rooms.find((r) => r.id === id);
    if (room?.locked || this.finishOf(plan, 'floor', id)?.id === look.id) return;
    app.setValue(AppState, 'floorPreviewFinish', look.id);
    app.setValue(AppState, 'floorPreviewRoom', id);
    this.finishes.hint('Trying ' + look.material.name + '. Tap to use it.');
  }

  update(delta: number): void {
    const app = this.app();
    if (!app) return;
    if (this.appliedMove && this.appliedMove.plan !== appContext().session.store.plan) this.appliedMove = undefined;
    const inXR = this.world.visibilityState.peek() !== VisibilityState.NonImmersive;
    const kind = app.getValue(AppState, 'selectedKind') ?? Selection.None;
    const id = app.getValue(AppState, 'selectedId') ?? '';
    const walking = inXR && app.getValue(AppState, 'tool') === Tool.Walkthrough;
    this.sampleFloor(app, inXR && !walking && (kind === Selection.Floor || (kind === Selection.Room && this.roomOpen === 'floor')) && this.panel?.object3D?.visible &&
      !this.typing && !interaction.movingObject && !app.getValue(AppState, 'settingsOpen') &&
      !app.getValue(AppState, 'workspaceOpen') ? id : '', delta);
    this.world.getSystem(SpatialSurfaceSystem)?.setWalkthrough(walking);
    if (walking) {
      if (this.typing) this.closeKeypad();
      this.pauseInspector();
      return;
    }
    const plan = editTarget().plan;
    const exists =
      (kind === Selection.Measure && plan.measures.some((m) => m.id === id)) ||
      (kind === Selection.Fixture && plan.fixtures.some((f) => f.id === id)) ||
      (kind === Selection.Wall && plan.walls.some((w) => w.id === id)) ||
      (kind === Selection.Door && plan.openings.some((o) => o.id === id)) ||
      (kind === Selection.Room && plan.rooms.some((r) => r.id === id)) ||
      kind === Selection.Floor ||
      (kind === Selection.Cutout && plan.cutouts.some((x) => x.id === id)) ||
      (kind === Selection.HiddenRegion && plan.hiddenRegions.some((r) => r.id === id));
    if (kind !== Selection.None && !exists) {
      // Undo or delete removed the selected item.
      this.select(app, Selection.None, '');
      return;
    }
    // Lining up has its own panel and moves everything, and measuring the ceiling means looking up:
    // an item's panel would only be in the way.
    const tool = app.getValue(AppState, 'tool');
    if (this.measuringRoom && tool === Tool.Ceiling && plan.settings.joistHeight !== null) {
      app.setValue(AppState, 'tool', Tool.Select);
      say(app, `Ceiling measured at ${formatLength(plan.settings.joistHeight)}.`, 'done');
      return;
    }
    const available = inXR && !app.getValue(AppState, 'workspaceOpen') && !app.getValue(AppState, 'settingsOpen') &&
      tool !== Tool.Align && tool !== Tool.Scan && tool !== Tool.Ceiling;
    if (
      this.deleted &&
      (!available || exists || plan !== this.deleted.plan || performance.now() >= this.deleted.expires)
    )
      this.deleted = null;
    const move = available && exists ? this.selectedMove(kind, id) : undefined;
    const key = available && exists ? move ? 'move:' + move.resultId : `${kind}:${id}` : this.deleted ? 'undo-delete' : '';
    // Pause the same inspector without resetting its details or its hand-placed pose.
    // Leave numeric entry and the short-lived delete undo action alone.
    if (interaction.movingObject && available && exists && !this.typing) {
      this.pauseInspector();
      return;
    }
    if (this.inspectorPaused) {
      this.inspectorPaused = false;
      if (key && key === this.shownKey) {
        const panel = this.panel?.object3D;
        if (panel && isPanelOutOfRange(panel, this.player.head)) this.placeNear(kind, id);
        setPanelActive(this.panel, true);
      }
    }
    if (key !== this.shownKey) {
      this.closeRoomKeyboard?.();
      this.shownKey = key;
      this.detailsOpen = false;
      // A room just made has no real name yet: start there.
      this.roomOpen = kind === Selection.Room && /^Room \d+$/.test(plan.rooms.find((r) => r.id === id)?.name ?? '') ? 'name' : '';
      if (key && this.measuringRoom) {
        if (kind === Selection.Room && id === this.measuringRoom) this.roomOpen = 'ceiling';
        this.measuringRoom = '';
      }
      this.wallFinishOpen = false;
      this.itemFinishOpen = false;
      this.itemPart = '';
      this.typing = false;
      setPanelActive(this.keypad, false);
      setPanelActive(this.panel, key !== '');
      const undo = key === 'undo-delete';
      this.doc?.getElementById('insp-edit')?.setProperties({ display: undo || move ? 'none' : 'flex' });
      this.doc?.getElementById('insp-move-review')?.setProperties({display: move ? 'flex' : 'none'});
      this.doc?.getElementById('insp-undo-row')?.setProperties({ display: undo ? 'flex' : 'none' });
      this.leaderReveal.start();
      this.leader.visible = key !== '' && !undo;
      if (key && !undo) this.placeNear(kind, id);
      this.planVersion = '';
      this.lastLeaderPlan = undefined;
    }
    if (!key || key === 'undo-delete' || this.typing) return this.companion.reset();
    const panel = this.panel?.object3D;
    if (interaction.gripPanel === panel) this.companion.reset();
    else if (panel && this.companion.leftBehind(panel, this.player.head, delta)) {
      this.companion.reset();
      this.placeNear(kind, id);
    }
    const { theta, tx, tz } = appContext().transform;
    if (
      plan !== this.lastLeaderPlan ||
      theta !== this.anchorTransform.x ||
      tx !== this.anchorTransform.y ||
      tz !== this.anchorTransform.z
    ) {
      this.anchorTransform.set(theta, tx, tz);
      this.lastLeaderPlan = plan;
      if (!this.leader.visible) this.leaderReveal.start();
      this.leader.visible = this.selectionAnchor(plan, kind, id, this.anchor);
    }
    this.holdTop(delta);
    this.finishes.update();
    this.refreshLeader();
    if (this.leader.visible && !this.leaderReveal.finished) {
      const progress = this.leaderReveal.step(delta, reducedMotion() || interaction.gripPanel === this.panel?.object3D);
      this.ribbon.revealFromEnd(progress);
      this.leaderDot.scale.setScalar(1 + .35 * (1 - progress));
      this.panelDot.visible = this.ribbon.geometry.drawRange.start === 0;
    }
    // The cut's preview line changes on its own (the scan loads, the room's place comes back): refresh on that too.
    const status = this.cutStatus(kind, id);
    if (plan !== this.lastInfoPlan || plan.updatedAt !== this.planVersion || status !== this.statusShown || this.updateGapSide()) {
      this.lastInfoPlan = plan;
      this.planVersion = plan.updatedAt;
      this.statusShown = status;
      this.refresh(kind, id);
    }
  }

  /** A panel grows from its middle, which slid other buttons under your pointer: grow and shrink it downward instead. */
  private holdTop(delta: number): void {
    const panel = this.panel?.object3D;
    const height = this.doc?.getElementById('inspector-root')?.size.peek()?.[1] ?? 0;
    if (panel && this.keepTop > 0 && height && this.height && interaction.gripPanel !== panel)
      panel.translateY(((this.height - height) / 2) * 0.01 * panel.scale.y);
    this.keepTop -= delta;
    this.height = height;
  }

  private pauseInspector(): void {
    if (this.inspectorPaused) return;
    this.inspectorPaused = true;
    setPanelActive(this.panel, false);
    this.leader.visible = false;
    this.lastLeaderPlan = undefined;
  }

  /** Whether something locked wears this finish, so changing it would change that too. */
  private materialLocked(plan: Plan, id: string): boolean {
    return (
      plan.walls.some((w) => w.locked && w.materialId === id) ||
      plan.rooms.some((r) => r.locked && (r.floorMaterialId === id || r.ceilingMaterialId === id)) ||
      plan.fixtures.some((f) => f.locked && fixtureMaterialIds(f).includes(id))
    );
  }

  private selectedMove(kind: string | null, id: string | null) {
    const {store, review} = appContext().session;
    if (kind !== Selection.Fixture || !review.isCurrent(store.plan) || !review.keptCount) return;
    const move = singleFurnitureMove(review.activeProposal);
    return move && (id === move.id || id === move.resultId) ? move : undefined;
  }

  private refresh(kind: string, id: string): void {
    const plan = editTarget().plan;
    const text = (el: string, value: string) =>
      this.doc?.getElementById<UIKit.Text>(el)?.setProperties({ text: value });
    const {store, review} = appContext().session;
    const view = review.isCurrent(store.plan) && (kind === Selection.Fixture || kind === Selection.HiddenRegion)
      ? review.previewCompareMode === 'before' ? 'Before - ' : 'Preview - '
      : '';
    const show = (el: string, on: boolean) =>
      this.doc?.getElementById(el)?.setProperties({ display: on ? 'flex' : 'none' });
    const pick = (el: string, on: boolean) =>
      this.doc?.getElementById(el)?.setProperties({ variant: on ? 'primary' : 'secondary' } as never);
    const move = this.selectedMove(kind, id);
    if (move) {
      const fixture = plan.fixtures.find(item => item.id === id);
      text('insp-move-title', fixture?.label || fixture?.category || 'Move furniture');
      pick('insp-move-before', review.previewCompareMode === 'before');
      pick('insp-move-after', review.previewCompareMode === 'after');
      return;
    }
    show('insp-undo-move', !review.isCurrent(store.plan) && this.appliedMove?.plan === store.plan && this.appliedMove.id === id);
    const ROWS = [
      'wall-row-1',
      'wall-height-steps',
      'door-hardware',
      'door-look-row',
      'door-gaps',
      'wall-row-2',
      'wall-row-4',
      'wall-row-3',
      'door-row',
      'door-width-row',
      'door-size-row',
      'cutout-size-row',
      'cutout-color-row',
      'room-name-open',
      'room-row',
      'room-floor-open',
      'wall-finish-open',
      ...FINISH_ROWS,
      'room-ceiling-open',
      'room-ceiling-row',
      'room-height-row',
      'ceil-info',
      'ceil-measure',
      'pin-row',
      'item-finish-open',
      'fixture-row',
      'soffit-clearance-row',
      'insp-hidden-row',
    ];
    const only = (...rows: string[]) => ROWS.forEach((r) => show(r, rows.includes(r)));
    this.gapEnds = undefined;
    show('wall-cutout', false);
    const fixture = plan.fixtures.find((item) => item.id === id);
    const furniture = kind === Selection.Fixture && fixture?.shape === 'box' &&
      fixture.category !== 'soffit' && fixture.kind === 'new' && !fixture.locked;
    const quick = furniture && !this.detailsOpen;
    const finishable = kind === Selection.Fixture && !!fixture && fixture.shape !== 'point' && fixture.kind === 'new' && !fixture.locked;
    // Items Ask AI made are already as detailed as it could; changing those starts from what you ask.
    show('insp-realistic', finishable && fixture.category !== 'soffit' && isPlainModel(plan, fixture));
    /** An item's finish, under whatever else its panel shows. */
    const showItemFinish = () => {
      if (!finishable) return;
      const parts = this.parts(plan, id), worn = [...new Set((parts.length ? parts : [undefined]).flatMap((p) => fixtureLook(plan, fixture, p)?.material.name ?? []))];
      text('item-finish-value', worn.length ? worn.join(', ').slice(0, 30) : 'As it came');
      pick('item-finish-open', this.itemFinishOpen);
      show('item-finish-open', true);
      if (!this.itemFinishOpen) return;
      this.showFinishes(plan, kind, id, false);
      for (const row of this.finishRows) show(row, true);
    };
    show('quick-rotate', quick);
    show('quick-size-row', quick);
    show('insp-info', !quick);
    show('fixture-details', furniture);
    text('fixture-details-label', quick ? 'More' : 'Less');
    const hideable = kind === Selection.Fixture && fixture?.shape === 'box' && fixture.kind === 'real';
    show('insp-hide-real', hideable);
    const lockable = inspectorLockable(plan, kind, id);
    show('insp-lock', !!lockable && !quick);
    text('insp-lock-label', lockable?.locked ? 'Unlock' : 'Lock');
    show('insp-delete', kind !== Selection.HiddenRegion && kind !== Selection.Floor && !lockable?.locked);

    const opening = plan.openings.find((x) => x.id === id),
      cutout = plan.cutouts.find((x) => x.id === id),
      wall = plan.walls.find((x) => x.id === id);
    const structural = (kind === Selection.Wall && !!wall && !wall.demolish && !wall.locked) ||
      (kind === Selection.Door && !!opening && !opening.locked);
    show('structure-details', structural);
    text('structure-details-label', this.detailsOpen ? 'Less' : 'More');
    const compact = structural && !this.detailsOpen;
    const item = fixture ?? opening ?? cutout;
    const host =
      opening?.wallId ??
      cutout?.wallId ??
      (fixture?.attachment.kind === 'wall' ? fixture.attachment.wallId : undefined);
    const hostWall = plan.walls.find((x) => x.id === host);
    const editable = !!item && !item.locked && (!hostWall || (!hostWall.locked && !hostWall.demolish));
    const center = editable && !!(opening || cutout || fixture?.shape === 'rect');
    const spacing = !!wall && !wall.locked && !!nearestParallelWall(plan, id);
    show('insp-duplicate', editable);
    show('insp-center-wall', center);
    show('wall-space', spacing);
    show('insp-actions-row', !compact && (editable || center || spacing || hideable));
    show('insp-ask-ai', ['wall', 'door', 'cutout', 'room', 'floor', 'fixture', 'hidden-region'].includes(kind));
    if (fixture) {
      show('fixture-turns', editable && fixture.shape === 'box' && fixture.category !== 'soffit');
      const angle = fixture.shape === 'box' ? Math.round(fixture.yaw * 180 / Math.PI) : 0;
      text('fixture-angle', 'Turn ' + ((angle % 360 + 360) % 360) + '°');
      show('fixture-swap', editable && fixture.shape !== 'point' && fixture.category !== 'soffit');
      for (const dimension of ['width', 'depth', 'height']) show(`fixture-${dimension}-row`, fixture.shape !== 'point');
      show('fixture-elev-val', fixture.shape !== 'point');
      show('pin-elev-val', fixture.shape === 'point');
      text('pin-elev-value', formatLength(fixture.z));
      text('fixture-kind-label', fixture.kind === 'real' ? 'Mark as planned' : 'Mark as real');
      const dimensions = {
        width: fixture.width,
        depth: fixture.depth,
        height: fixtureTop(plan, fixture) - fixture.z,
        z: fixture.z,
      };
      for (const field of ['width', 'depth', 'height', 'z'] as const) {
        const value = formatLength(dimensions[field]);
        text(`fixture-${field}-value`, value);
        if (quick && field !== 'z') text(`quick-${field}-value`, value);
      }
    }
    if (kind === Selection.HiddenRegion) {
      const region = plan.hiddenRegions.find((r) => r.id === id)!;
      text('insp-title', view + 'Hidden: ' + region.label);
      const now = hiddenRegionStatus(id);
      show('insp-info', false);
      text('insp-hidden-status', now.title);
      text('insp-hidden-detail', now.detail);
      this.doc?.getElementById('insp-hidden-dot')?.setProperties({
        backgroundColor: now.tone === 'good' ? PALETTE.accent : now.tone === 'busy' ? PALETTE.busy : PALETTE.line,
      });
      only('insp-hidden-row');
      for (const field of ['width', 'depth', 'height', 'z'] as const)
        text('insp-hidden-' + field + '-value', formatLength(region[field]));
      text('insp-hidden-turn-value', (((Math.round((region.yaw * 180) / Math.PI) % 360) + 360) % 360) + '°');
      text('insp-hidden-brightness-value', Math.round(region.brightness * 100) + '%');
      for (const mode of ['auto', 'planned', 'ghost']) pick('insp-hidden-mode-' + mode, region.mode === mode);
      const stopped: Record<string, boolean> = {
        'z-less': region.z <= 0,
        'brightness-less': region.brightness <= 0.2 || region.mode === 'ghost',
        'brightness-more': region.brightness >= 1.8 || region.mode === 'ghost',
      };
      for (const btn of ['width', 'depth', 'height', 'z', 'z-less', 'z-more', 'turn-less', 'turn-more', 'brightness-less', 'brightness-more', 'mode-auto', 'mode-planned', 'mode-ghost', 'restore'])
        this.doc?.getElementById('insp-hidden-' + btn)?.setProperties({ disabled: region.locked || !!stopped[btn] });
    } else if (kind === Selection.Wall) {
      const w = plan.walls.find((x) => x.id === id)!;
      text('insp-title', w.kind === 'existing' ? 'Real wall' : 'Planned wall');
      const clear = wallClearLength(plan, w);
      const centre = wallLength(plan, w);
      const lengthText =
        Math.abs(clear - centre) > 0.25 ? `${formatLength(clear)} between real walls` : `${formatLength(centre)} long`;
      const from =
        w.thicknessFrom === 'faces'
          ? ', measured from both faces'
          : w.thicknessFrom === 'default'
            ? ', assumed: only one face seen'
            : w.thicknessFrom === 'manual'
              ? ', set by you'
              : '';
      text('insp-info', w.kind === 'existing' ? `${lengthText}, ${formatLength(w.thickness)} thick${from}`
        : w.locked ? 'Unlock to edit' : Math.abs(clear - centre) > .25 ? 'Length is measured between wall faces.' : 'Tap a size to type it.');
      show('insp-info', !compact || w.kind === 'existing' || Math.abs(clear - centre) > .25);
      text('wall-length-value', formatLength(clear));
      text('wall-height-value', formatLength(w.height));
      text('wall-thick-value', formatLength(w.thickness));
      show('wall-studs', w.kind === 'new');
      text('wall-studs-label', w.framing.studSize === '2x4' ? 'Use 2x6 studs' : 'Use 2x4 studs');
      text('wall-kind-label', w.kind === 'new' ? 'Mark as real' : 'Mark as planned');
      show('wall-cutout', w.kind === 'existing' && !w.demolish);
      show('wall-remove', !compact);
      if (w.demolish) {
        text('insp-title', 'Real wall (to remove)');
        text('insp-info', `${lengthText}, ${formatLength(w.height)} tall. ${this.cutStatus(kind, id)}`);
        text('wall-remove-label', 'Keep wall');
        only('wall-row-3');
      } else {
        text('wall-remove-label', 'Plan to remove');
        only('wall-row-1', 'wall-row-4');
        show('wall-height-steps', !compact);
        const wallLook = this.finishOf(plan, 'wall', id);
        text('wall-finish-value', wallLook?.material.name ?? (wall?.paint ? wall.paint[0]!.toUpperCase() + wall.paint.slice(1) + ' paint' : 'None'));
        pick('wall-finish-open', this.wallFinishOpen);
        show('wall-finish-open', !!wall && !wall.locked);
        if (this.wallFinishOpen && wall && !wall.locked) {
          this.showFinishes(plan, kind, id, false);
          for (const row of this.finishRows) show(row, true);
        }
        show('wall-row-2', !compact);
        show('wall-row-3', w.kind === 'existing');
      }
    } else if (kind === Selection.Measure) {
      const { a, b } = plan.measures.find((m) => m.id === id)!;
      text('insp-title', 'Measurement');
      text('insp-info', formatLength(Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)));
      only();
    } else if (kind === Selection.Fixture && panelKind(plan, kind, id) === 'fixture') {
      const f = plan.fixtures.find((item) => item.id === id)!;
      text('insp-title', view + (f.label || f.category));
      if (!quick) text('insp-info', (f.kind === 'real' ? 'Real' : 'Planned') + (f.locked ? '. Unlock to edit.' : '. Tap a size to type it.'));
      if (quick) only();
      else only('fixture-row');
      showItemFinish();
    } else if (panelKind(plan, kind, id) === 'pin') {
      const pin = fixtureMarkers(plan).find((item) => item.id === id)!;
      text('insp-title', MARKER_INFO[pin.type].name);
      text('insp-info', `${formatLength(pin.z)} above floor`);
      only('pin-row', 'fixture-row');
    } else if (kind === Selection.Room) {
      const r = plan.rooms.find((x) => x.id === id)!;
      const face = faceAt(findRoomFaces(plan), r.seed);
      text('insp-title', r.name);
      const floor = roomFloor(plan.settings, r);
      text(
        'insp-info',
        face
          ? `${face.areaSqFt.toFixed(0)} sq ft${needsEgress(plan, r, face) ? '. No egress window yet. Bedrooms usually need one; check your local code.' : ''}`
          : 'Walls around it are no longer closed.',
      );
      ROOM_CHIPS.forEach((n, i) => {
        const label = availableRoomName(plan.rooms, n, id);
        text(`rn-${i}-label`, label);
        pick(`rn-${i}`, r.name === label);
      });
      const c = ceilingFor(plan, r, face?.outline ?? null);
      for (const t of CEILING_TYPES) pick(`rc-${t}`, c.type === t);
      text('ceiling-height-value', c.height === null ? 'Height' : formatLength(c.height));
      const open = this.roomOpen;
      for (const part of ['name', 'floor', 'ceiling']) pick(`room-${part}-open`, open === part);
      text('room-name-value', r.name);
      const ownFloor = r.finish !== 'none' || !!r.floorMaterialId;
      text('room-floor-value', floor.finish === 'none' && !floor.materialId ? 'None' : floorName(plan, floor) + (ownFloor ? '' : ' (whole floor)'));
      if (open === 'floor' || open === 'ceiling') this.showFinishes(plan, kind, id, r.locked);
      text('room-ceiling-value', { open: 'Open joists', drywall: 'Drywall', drop: 'Drop ceiling' }[c.type] +
        (ceilingLook(plan, r) ? ', ' + ceilingLook(plan, r)!.material.name.toLowerCase() : c.height === null ? '' : ', ' + formatLength(c.height)));
      text('ceil-info', ceilingSummary(c, plan.settings.joistHeight !== null));
      only(
        'room-name-open',
        ...(open === 'name' ? ['room-row'] : []),
        'room-floor-open',
        ...(open === 'floor' ? this.finishRows : []),
        'room-ceiling-open',
        ...(open === 'ceiling'
          ? ['room-ceiling-row', 'ceil-info', ...(c.height === null ? ['ceil-measure'] : [...(c.type === 'open' ? [] : ['room-height-row']), ...this.finishRows])]
          : []),
      );
    } else if (kind === Selection.Floor) {
      text('insp-title', 'Whole floor');
      text('insp-info', plan.rooms.some((r) => r.locked) ? 'One finish for every room that is not locked.' : 'One finish for every room.');
      this.showFinishes(plan, kind, id, false);
      only(...this.finishRows);
    } else if (kind === Selection.Cutout) {
      const c = plan.cutouts.find((x) => x.id === id)!;
      const us = c.points.map((p) => p.u);
      const vs = c.points.map((p) => p.v);
      const shape = c.points.length === 4 ? 'Cut-out' : `Cut-out (${c.points.length} corners)`;
      text('insp-title', shape);
      text(
        'insp-info',
        `${formatLength(Math.max(...us) - Math.min(...us))} wide, ${formatLength(Math.max(...vs) - Math.min(...vs))} tall, ${formatLength(Math.min(...vs))} off the floor. ${this.cutStatus(kind, id)}`,
      );
      text('cut-width-value', formatLength(Math.max(...us) - Math.min(...us)));
      text('cut-height-value', formatLength(Math.max(...vs) - Math.min(...vs)));
      text('cut-sill-value', 'Sill ' + formatLength(Math.min(...vs)));
      const colors = ['Orange', 'Blue', 'Mint', 'Pink', 'White'];
      text(
        'cutout-color-label',
        'Outline: ' +
          (colors[CUTOUT_COLORS.findIndex((color) => color === (c.color ?? CUTOUT_DEFAULT_COLOR))] ??
            c.color ??
            'Orange'),
      );
      only('cutout-size-row', 'cutout-color-row');
    } else if (panelKind(plan, kind, id) === 'soffit') {
      const sf = fixtureSoffits(plan).find((x) => x.id === id)!;
      const len = sf.a && sf.b ? Math.hypot(sf.b.x - sf.a.x, sf.b.y - sf.a.y) : 0;
      text('insp-title', 'Soffit');
      text(
        'insp-info',
        `${len ? `${formatLength(len)} long, ` : ''}${sf.width ? `${formatLength(sf.width)} wide, ` : ''}bottom ${formatLength(sf.bottom)} off the floor`,
      );
      text('soffit-elev-value', formatLength(sf.bottom));
      only('soffit-clearance-row');
      showItemFinish();
    } else {
      const o = plan.openings.find((x) => x.id === id)!;
      text('insp-title', o.type === 'door' ? 'Door' : o.type === 'window' ? 'Window' : 'Opening');
      text('insp-info', o.locked ? 'Unlock to edit' : 'Drag the center to move or an edge to resize.');
      text('door-width-label', formatLength(o.width));
      show('door-type', o.type !== 'window');
      text('door-type-label', o.type === 'door' ? 'Make opening' : 'Make door');
      const onReal = plan.walls.find((w) => w.id === o.wallId)?.kind === 'existing';
      const status = this.cutStatus(kind, id);
      if (onReal) {
        text(
          'insp-title',
          `${o.type === 'door' ? 'Door' : o.type === 'window' ? 'Window' : 'Opening'} in real wall (${o.kind === 'new' ? 'planned' : 'already there'})`,
        );
        text('door-kind-label', o.kind === 'new' ? 'Mark as real' : 'Mark as planned');
        if (status) text('insp-info', status);
      }
      show('insp-info', !compact || !!status);
      show('door-center-axis', compact && center && o.type === 'door');
      text('door-height-value', formatLength(o.height));
      text('door-sill-value', formatLength(o.sill));
      only('door-size-row');
      if (editable && hostWall) {
        const gaps = doorClearances(plan, id);
        if (gaps) {
          this.gapEnds = wallEnds(plan, hostWall);
          this.updateGapSide();
          text('gap-left-value', 'Left gap ' + formatLength(this.gapFromA ? gaps.fromA : gaps.fromB));
          text('gap-right-value', 'Right gap ' + formatLength(this.gapFromA ? gaps.fromB : gaps.fromA));
          show('door-gaps', true);
        }
      }
      show('door-hardware', o.type === 'door');
      // A door that is already there looks how it looks.
      if (o.type === 'door' && o.kind === 'new') {
        show('door-look-row', true);
        for (const look of ['panel', 'flat', 'glass']) pick(`door-look-${look}`, o.look === look);
        if (editable) {
          text('item-finish-value', this.finishOf(plan, 'door', id)?.material.name ?? 'White');
          pick('item-finish-open', this.itemFinishOpen);
          show('item-finish-open', true);
          if (this.itemFinishOpen) {
            this.showFinishes(plan, kind, id, false);
            for (const row of FINISH_ROWS) show(row, true);
          }
        }
      }
      show('door-row', !compact);
      show('door-width-row', !compact);
      show('door-sill-axis', o.type !== 'door');
      show('door-kind', onReal);
    }
  }

  /** Adds what the cut shows, or what is still needed before it can (see previewStatus). */
  private seeThroughHint(message: string, id: string): string {
    return `${message} ${previewStatus(id)}`;
  }

  /** The cut the selection is, if any (a removed wall, a new opening in a real wall, a cut-out): its preview line. */
  private cutStatus(kind: string, id: string): string {
    const plan = editTarget().plan;
    if (kind === Selection.HiddenRegion)
      return hiddenRegionStatus(id).title;
    if (kind === Selection.Cutout) return previewStatus(id);
    if (kind === Selection.Wall && plan.walls.find((w) => w.id === id)?.demolish) return previewStatus(id);
    if (kind === Selection.Door) {
      const o = plan.openings.find((x) => x.id === id);
      if (o && o.kind === 'new' && plan.walls.find((w) => w.id === o.wallId)?.kind === 'existing')
        return previewStatus(id);
    }
    return '';
  }

  /**
   * Put the panel between you and the selected thing, a little to the right
   * of it so the thing (and its handles) stay visible, at a comfortable reach;
   * a thick leader ribbon ties the panel to what it describes.
   */
  private placeNear(kind: string, id: string): void {
    if (!this.selectionAnchor(editTarget().plan, kind, id, this.anchor)) return this.placeInFront();
    this.player.head.getWorldPosition(this.head);
    const dx = this.anchor.x - this.head.x;
    const dz = this.anchor.z - this.head.z;
    const flat = Math.hypot(dx, dz);
    if (flat < 0.3) return this.placeInFront();
    let ux = dx / flat;
    let uz = dz / flat;
    // Toward the selection, but never more than MAX_OFF_GAZE from where you look: a wall's anchor can be
    // far along it, and the panel followed it out of view.
    this.player.head.getWorldQuaternion(this.quat);
    this.offset.set(0, 0, -1).applyQuaternion(this.quat);
    const gaze = Math.atan2(this.offset.x, -this.offset.z);
    let off = Math.atan2(ux, -uz) - gaze;
    off = Math.atan2(Math.sin(off), Math.cos(off));
    if (Math.hypot(this.offset.x, this.offset.z) > 0.2 && Math.abs(off) > MAX_OFF_GAZE) {
      const yaw = gaze + Math.sign(off) * MAX_OFF_GAZE;
      ux = Math.sin(yaw);
      uz = -Math.cos(yaw);
    }
    // Your right, across the line of sight (the dock is on your left hand).
    const rx = -uz;
    const rz = ux;
    const reach = Math.min(Math.max(flat - 0.35, 0.6), 0.9, this.reachBeforeWall(kind, id, ux, uz));
    const obj = this.panel?.object3D;
    if (!obj) return;
    obj.position.set(this.head.x + ux * reach + rx * 0.24, this.head.y - 0.15, this.head.z + uz * reach + rz * 0.24);
    obj.lookAt(this.head);
    this.leaderPanelPosition.set(Infinity, Infinity, Infinity);
  }

  /** How far out the panel can sit and still be on your side of the door's wall, clear of the door standing ajar. */
  private reachBeforeWall(kind: string, id: string, ux: number, uz: number): number {
    if (kind !== Selection.Door) return Infinity;
    const { plan } = editTarget(), { transform } = appContext();
    const wall = plan.walls.find((w) => w.id === plan.openings.find((o) => o.id === id)?.wallId);
    if (!wall) return Infinity;
    const ends = wallEnds(plan, wall), a = planToWorld(transform, ends.a), b = planToWorld(transform, ends.b);
    const length = Math.hypot(b.x - a.x, b.z - a.z) || 1;
    let nx = (b.z - a.z) / length, nz = -(b.x - a.x) / length;
    let away = (a.x - this.head.x) * nx + (a.z - this.head.z) * nz;
    if (away < 0) [nx, nz, away] = [-nx, -nz, -away];
    const toward = ux * nx + uz * nz, right = -uz * nx + ux * nz;
    // The panel spans about 4 to 44 cm to your right.
    return toward < 0.2 ? Infinity : Math.max(0.42, (away - 0.22 - Math.max(0.04 * right, 0.44 * right)) / toward);
  }

  private refreshLeader(): void {
    const panel = this.panel?.object3D;
    if (!panel || !this.leader.visible) return;
    panel.getWorldPosition(this.leaderStart);
    panel.getWorldDirection(this.leaderDirection);
    if (
      this.leaderStart.equals(this.leaderPanelPosition) &&
      this.anchor.equals(this.leaderAnchorPosition) &&
      this.leaderDirection.equals(this.leaderPanelDirection)
    )
      return;
    this.leaderPanelPosition.copy(this.leaderStart);
    this.leaderAnchorPosition.copy(this.anchor);
    this.leaderPanelDirection.copy(this.leaderDirection);
    const { x, z } = this.leaderDirection;
    this.leaderDirection.set(-z, -0.2, x).normalize();
    this.leaderStart.x -= z * 0.2;
    this.leaderStart.z += x * 0.2;
    writePointerCurve(this.leaderPositions, this.leaderStart, this.anchor, this.leaderDirection);
    this.leaderPoints[0]!.copy(this.leaderStart);
    for (let i = 1; i <= CURVE_SEGMENTS; i++) this.leaderPoints[i]!.fromArray(this.leaderPositions, i * 6 - 3);
    this.ribbon.reset();
    this.ribbon.append(this.leaderPoints, 0.006);
    this.ribbon.finish();
    this.panelDot.position.copy(this.leaderStart);
    this.leaderDot.position.copy(this.anchor);
  }

  /** World point the selection is about: wall middle or door center at handle height, room label. */
  private selectionAnchor(plan: Plan, kind: string, id: string, out: Vector3): boolean {
    const { transform } = appContext();
    if (kind === Selection.HiddenRegion) {
      const r = plan.hiddenRegions.find((r) => r.id === id);
      if (!r) return false;
      const w = planToWorld(transform, r);
      out.set(w.x, (r.z + r.height / 2) * INCH_M, w.z);
      return true;
    }
    if (kind === Selection.Measure || kind === Selection.Fixture) {
      const measure = plan.measures.find((m) => m.id === id);
      const f = plan.fixtures.find((item) => item.id === id);
      if (kind === Selection.Measure && measure) {
        const { a, b } = measure;
        const at = planToWorld(transform, { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
        out.set(at.x, ((a.z + b.z) / 2) * INCH_M, at.z);
      } else if (f) {
        const poly = fixtureFootprint(plan, f);
        if (!poly.length) return false;
        const center = poly.reduce((sum, p) => ({ x: sum.x + p.x / poly.length, y: sum.y + p.y / poly.length }), {
          x: 0,
          y: 0,
        });
        const at = planToWorld(transform, center);
        out.set(at.x, ((f.z + fixtureTop(plan, f)) / 2) * INCH_M, at.z);
      } else return false;
      return true;
    }
    if (panelKind(plan, kind, id) === 'pin') {
      const pin = fixtureMarkers(plan).find((item) => item.id === id);
      if (!pin) return false;
      const w = planToWorld(transform, pin);
      out.set(w.x, pin.z * INCH_M, w.z);
      return true;
    }
    if (kind === Selection.Room) {
      const r = plan.rooms.find((x) => x.id === id);
      const face = r && faceAt(findRoomFaces(plan), r.seed);
      if (!face) return false;
      const w = planToWorld(transform, face.center);
      out.set(w.x, 0.05, w.z);
      return true;
    }
    if (kind === Selection.Cutout) {
      const c = plan.cutouts.find((x) => x.id === id);
      const w = c && plan.walls.find((x) => x.id === c.wallId);
      if (!c || !w) return false;
      const { a, b } = wallEnds(plan, w);
      const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
      const u = c.points.reduce((s, p) => s + p.u, 0) / c.points.length;
      const v = c.points.reduce((s, p) => s + p.v, 0) / c.points.length;
      const at = planToWorld(transform, { x: a.x + ((b.x - a.x) * u) / len, y: a.y + ((b.y - a.y) * u) / len });
      out.set(at.x, v * INCH_M, at.z);
      return true;
    }
    if (panelKind(plan, kind, id) === 'soffit') {
      const sf = fixtureSoffits(plan).find((x) => x.id === id);
      if (!sf) return false;
      const c = sf.poly.reduce((acc, p) => ({ x: acc.x + p.x / sf.poly.length, y: acc.y + p.y / sf.poly.length }), {
        x: 0,
        y: 0,
      });
      const w = planToWorld(transform, c);
      out.set(w.x, sf.bottom * INCH_M, w.z);
      return true;
    }
    const h = handlesFor(plan, kind, id).find((x) => x.kind !== 'node');
    if (!h) return false;
    const w = planToWorld(transform, h);
    out.set(w.x, h.z * INCH_M, w.z);
    return true;
  }

  private readonly companion = new PanelCompanion();

  private placeInFront(): void {
    this.leader.visible = false;
    const panel = this.panel?.object3D;
    if (panel) placePanelInFront(panel, this.player.head, { distance: .7, elevation: -.15, lateral: .25 });
  }

  // --- Keypad ----------------------------------------------------------------

  /** What the keypad is typing: the wall's length, its thickness, or how far to move it. */
  private dimension?: {
    label: string;
    currentInches: number;
    min: number;
    max: number;
    allowFeetInches: boolean;
    apply: (inches: number) => boolean;
  };
  private openDimension(field: string): void {
    const id = this.app()?.getValue(AppState, 'selectedId');
    if (!id) return;
    const store = editTarget(),
      plan = store.plan;
    const spec = (label: string, currentInches: number, min: number, max: number, apply: (value: number) => boolean) =>
      this.openKeypad({ label, currentInches, min, max, allowFeetInches: true, apply });
    const w = plan.walls.find((x) => x.id === id),
      o = plan.openings.find((x) => x.id === id),
      c = plan.cutouts.find((x) => x.id === id),
      f = plan.fixtures.find((x) => x.id === id);
    if (field === 'wall-space' && w && !w.locked) {
      const target = nearestParallelWall(plan, id);
      if (!target) return;
      return spec('Distance to opposite wall', target.gap, 0.25, 2400, (v) => {
        const now = nearestParallelWall(store.plan, id);
        if (!now || now.id !== target.id) return false;
        const delta = now.gap - v;
        return slideWallTo(store, id, now.normal, 0, delta) === delta;
      });
    }
    if (field === 'wall-height' && w)
      return spec('Wall height', w.height, 24, 240, (v) =>
        store.edit('Wall height', (d) => (setWallHeight(d, id, v), true)),
      );
    if (o) {
      const host = plan.walls.find((x) => x.id === o.wallId);
      if (!host) return;
      if (field === 'gap-left' || field === 'gap-right') {
        const gaps = doorClearances(plan, id);
        if (!gaps || !this.gapEnds || host.locked || host.demolish || o.locked) return;
        // Bind the displayed endpoint for the entire keypad interaction.
        const left = field === 'gap-left';
        const fromA = left === this.gapFromA;
        return spec(left ? 'Gap from left end' : 'Gap from right end', fromA ? gaps.fromA : gaps.fromB,
          OPENING_END_CLEARANCE, wallLength(plan, host) - o.width - OPENING_END_CLEARANCE, value => {
            const current = store.plan.openings.find(item => item.id === id);
            const wall = store.plan.walls.find(item => item.id === host.id);
            if (current?.wallId !== host.id || wall?.a !== host.a || wall?.b !== host.b) return false;
            return store.edit('Position opening', d => setOpeningGap(d, id, fromA, value));
          });
      }
      if (field === 'door-width')
        return spec('Opening width', o.width, 0.25, wallLength(plan, host), (v) =>
          store.edit('Opening width', (d) => setOpeningWidth(d, id, v)),
        );
      if (field === 'door-height')
        return spec('Opening height', o.height, 0.25, host.height - o.sill, (v) =>
          store.edit('Opening height', (d) => setOpeningHeight(d, id, v)),
        );
      if (field === 'door-sill')
        return spec('Opening sill', o.sill, 0, host.height - o.height, (v) =>
          store.edit('Opening sill', (d) => setOpeningSill(d, id, v)),
        );
    }
    if (c && field.startsWith('cut-')) {
      const b = cutoutBounds(c),
        key = field.slice(4) as 'width' | 'height' | 'sill';
      return spec('Cutout ' + key, key === 'sill' ? b.v : b[key], key === 'sill' ? 0 : 2, 2400, (v) =>
        store.edit('Resize cutout', (d) => setCutoutBounds(d, id, { [key]: v })),
      );
    }
    if (f?.category === 'soffit' && field === 'soffit-elev') {
      const top = plan.settings.joistHeight ?? plan.settings.wallHeight;
      return spec('Soffit clearance', f.z, 0.25, top - 1, (v) =>
        store.edit('Soffit clearance', (d) => (updateFixture(d, id, { z: v }), true)),
      );
    }
    if (f && field.startsWith('fixture-')) {
      const key = field.slice(8) as 'width' | 'depth' | 'height' | 'z';
      return spec(
        key === 'z' ? 'Elevation' : key,
        key === 'height' ? fixtureTop(plan, f) - f.z : f[key],
        key === 'z' ? 0 : 0.25,
        2400,
        (v) => store.edit('Resize fixture', (d) => (adjustFixture(d, id, { [key]: v }), true)),
      );
    }
    const hidden = plan.hiddenRegions.find((x) => x.id === id);
    if (hidden && !hidden.locked && field.startsWith('hidden-')) {
      const key = field.slice(7) as 'width' | 'depth' | 'height' | 'z';
      return spec(key === 'z' ? 'Off floor' : 'Box ' + key, hidden[key], key === 'z' ? 0 : 6, key === 'z' ? 120 : 240, (v) =>
        store.edit('Resize hidden area', (d) => {
          const r = d.hiddenRegions.find((r) => r.id === id);
          if (!r || r.locked) return false;
          r[key] = v;
          return true;
        }),
      );
    }
    if (field === 'ceiling') {
      const r = plan.rooms.find((x) => x.id === id);
      if (!r) return;
      const h = ceilingFor(plan, r, faceAt(findRoomFaces(plan), r.seed)?.outline ?? null).height;
      if (h !== null)
        return spec('Ceiling height', h, 1, plan.settings.joistHeight ?? 2400, (v) =>
          store.edit('Ceiling height', (d) => {
            const room = d.rooms.find((x) => x.id === id);
            if (!room) return false;
            room.ceilingHeight = v;
            return true;
          }),
        );
    }
  }
  private kpMode: 'length' | 'thickness' | 'move' = 'length';
  /** Move: toward you instead of away. */
  private moveToward = false;

  private openKeypad(mode: 'length' | 'thickness' | 'move' | NonNullable<InspectorSystem['dimension']>): void {
    const app = this.app();
    const id = app?.getValue(AppState, 'selectedId');
    if (
      app &&
      inspectorLockable(
        editTarget().plan,
        app.getValue(AppState, 'selectedKind'),
        app.getValue(AppState, 'selectedId') ?? '',
      )?.locked
    )
      return say(this.app(), 'Unlock the selected item first.');
    const plan = editTarget().plan;
    const wall = plan.walls.find((w) => w.id === id);
    if (typeof mode === 'string' && !wall) return;
    this.dimension = typeof mode === 'string' ? undefined : mode;
    this.typing = true;
    this.leader.visible = false;
    this.buffer = '';
    this.kpMode = typeof mode === 'string' ? mode : 'length';
    this.moveToward = false;
    const label =
      typeof mode !== 'string'
        ? `${mode.label} (now ${formatLength(mode.currentInches)})`
        : mode === 'length'
          ? `Wall length (now ${formatLength(wallClearLength(plan, wall!))})`
          : mode === 'thickness'
            ? `Thickness (now ${formatLength(wall!.thickness)}${wall!.knownFace ? '; the seen face stays put' : ''})`
            : 'Move the wall by';
    this.kpDoc?.getElementById<UIKit.Text>('kp-label')?.setProperties({ text: label });
    this.keypadError('');
    this.kpDoc?.getElementById('kflip')?.setProperties({ display: mode === 'move' ? 'flex' : 'none' });
    this.kpDoc?.getElementById<UIKit.Text>('kflip-label')?.setProperties({ text: 'Away from me' });
    this.showBuffer();
    const source = this.panel?.object3D,
      target = this.keypad?.object3D;
    // These panels are mutually exclusive. Share one pose across the swap.
    if (source && target) {
      target.position.copy(source.position);
      target.quaternion.copy(source.quaternion);
    }
    if (target && isPanelOutOfRange(target, this.player.head))
      placePanelInFront(target, this.player.head, { distance: 0.8, elevation: -0.12 });
    setPanelActive(this.panel, false);
    setPanelActive(this.keypad, true);
  }

  private type(text: string): void {
    if (this.buffer.length > 16) return;
    this.buffer += text;
    this.keypadError('');
    this.showBuffer();
  }

  private showBuffer(): void {
    this.kpDoc?.getElementById<UIKit.Text>('kp-value')?.setProperties({ text: this.buffer ? this.buffer : '_' });
    const inches = parseLength(this.buffer);
    this.kpDoc
      ?.getElementById<UIKit.Text>('kp-preview')
      ?.setProperties({ text: inches === null ? '' : formatLength(inches) });
  }

  private keypadError(text: string): void {
    this.kpDoc?.getElementById<UIKit.Text>('kp-error')?.setProperties({ text, display: text ? 'flex' : 'none' });
  }

  private commitKeypad(): void {
    if (this.dimension) {
      const entry = this.dimension,
        value = parseLength(this.buffer);
      if (
        value === null ||
        value < entry.min ||
        value > entry.max ||
        (!entry.allowFeetInches && this.buffer.includes("'")) ||
        !entry.apply(value)
      ) {
        this.keypadError('Dimension does not fit. Check the value and available space.');
        return;
      }
      say(this.app(), `${entry.label}: ${formatLength(value)}`);
      this.closeKeypad();
      return;
    }
    if (this.kpMode !== 'length') return this.commitWallEdit();
    const length = parseLength(this.buffer);
    if (length === null || length < 1) {
      this.keypadError("Can't read that. Try 10' 6 1/2\"");
      return;
    }
    const id = this.app()?.getValue(AppState, 'selectedId');
    // You type the length you see (face to face of real walls it runs into): add back what those ends take off.
    const plan = editTarget().plan;
    const wall = plan.walls.find((w) => w.id === id);
    const extra = wall ? wallLength(plan, wall) - wallClearLength(plan, wall) : 0;
    if (!id) return this.closeKeypad();
    const store = editTarget();
    const refused = store.blocked.count;
    const ok = store.edit('Wall length', (d) => {
      if (!setWallLength(d, id, length + extra)) return false;
      // Moving an end can take it into or out of a real wall: settle on the typed span.
      for (let i = 0; i < 2; i++) {
        const w = d.walls.find((x) => x.id === id) as typeof wall;
        if (!w) break;
        const off = length - wallClearLength(d as never, w);
        if (Math.abs(off) < 0.1) break;
        setWallLength(d, id, wallLength(d as never, w) + off);
      }
      return true;
    });
    if (!ok) {
      // Keep what you typed and say why, so you can fix it.
      const why =
        store.blocked.count !== refused
          ? store.blocked.message
          : 'That length does not work for this wall (both ends are joined to walls that cannot move).';
      this.keypadError(why);
      say(this.app(), why);
      return;
    }
    say(this.app(), `Wall set to ${formatLength(length)}.`);
    this.closeKeypad();
  }

  /** Thickness or move from the keypad, refused with the reason shown. */
  private commitWallEdit(): void {
    const value = parseLength(this.buffer);
    const label = (t: string) => this.keypadError(t);
    if (value === null || (this.kpMode === 'thickness' ? value < 0.5 || value > 36 : value <= 0)) {
      label(
        this.kpMode === 'thickness'
          ? 'Thickness between 1/2" and 36", e.g. 5 1/2'
          : 'Can\'t read that. Try 1 1/4" or 2\' 3"',
      );
      return;
    }
    const id = this.app()?.getValue(AppState, 'selectedId') as string | undefined;
    const store = editTarget();
    const wall = store.plan.walls.find((w) => w.id === id);
    if (!id || !wall) return this.closeKeypad();
    const refused = store.blocked.count;
    let ok: boolean;
    if (this.kpMode === 'thickness') {
      ok = store.edit('Wall thickness', (d) => (setWallThickness(d, id, value), true)) === true;
    } else {
      // Along the wall's normal, away from where you stand (or toward you).
      const plan = store.plan;
      const { a, b } = wallEnds(plan, wall);
      const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
      const n = { x: -(b.y - a.y) / len, y: (b.x - a.x) / len };
      this.player.head.getWorldPosition(this.head);
      const me = worldToPlan(appContext().transform, { x: this.head.x, z: this.head.z });
      const mine = (me.x - a.x) * n.x + (me.y - a.y) * n.y >= 0 ? 1 : -1;
      const sign = (this.moveToward ? 1 : -1) * mine;
      ok =
        store.edit('Move wall', (d) => (moveWall(d, id, { x: n.x * sign * value, y: n.y * sign * value }), true)) ===
        true;
    }
    if (!ok) {
      const why = store.blocked.count !== refused ? store.blocked.message : 'That does not work for this wall.';
      label(why);
      say(this.app(), why);
      return;
    }
    say(
      this.app(),
      this.kpMode === 'thickness'
        ? `Wall now ${formatLength(value)} thick${wall.knownFace ? '; the face the scan saw stays put' : ''}.`
        : `Moved ${formatLength(value)} ${this.moveToward ? 'toward' : 'away from'} you.`,
    );
    this.closeKeypad();
  }

  private closeKeypad(): void {
    const panel = this.panel?.object3D, keypad = this.keypad?.object3D;
    if (panel && keypad && this.typing) {
      panel.position.copy(keypad.position);
      panel.quaternion.copy(keypad.quaternion);
      if (isPanelOutOfRange(panel, this.player.head))
        placePanelInFront(panel, this.player.head, { distance: .8, elevation: -.12, lateral: .24 });
    }
    this.lastLeaderPlan = undefined;
    this.typing = false;
    this.dimension = undefined;
    setPanelActive(this.keypad, false);
    setPanelActive(this.panel, this.shownKey !== '');
    this.planVersion = '';
  }

  private select(app: Entity, kind: (typeof Selection)[keyof typeof Selection], id: string): void {
    app.setValue(AppState, 'selectedKind', kind);
    app.setValue(AppState, 'selectedId', id);
  }
}
