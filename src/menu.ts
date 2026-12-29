import { PALETTE } from './ui/palette.js';
import { OpenPanels, toastSlope } from './ui/toast-place.js';
import { panelPointers } from './input/panel-pointer.js';
import { interaction } from './input/interaction-router.js';
import { PanelReveal } from './core/edit-motion.js';
import { reducedMotion } from './ui/motion-preference.js';
import { keyboardVisible } from './ui/workspace-keyboard.js';
import { say } from './app/say.js';
import type { Object3D } from '@iwsdk/core';
import { feedback } from './input/feedback.js';
import { statusBus } from './app/status-bus.js';
import { editTarget } from './app/edit-target.js';
import { applyLabel, PROPOSAL_ACTIONS, runProposalAction, singleFurnitureMove, syncFurnitureSelection, viewProposalInRoom } from './ui/proposal-actions.js';
import { devPartsOff } from './dev-stats.js';
import { debugLog } from './app/debug-report.js';
import { captureService } from './capture/capture-service.js';
import {
  createSystem,
  PokeHand,
  Quaternion,
  UIKit,
  UIKitMLAsset,
  Vector3,
  VisibilityState,
  type Entity,
} from '@iwsdk/core';
import { SpatialSurfaceSystem } from './ui/spatial-surface-system.js';
import { DimensionHUD } from './ui/dimension-hud.js';
import { variantName } from './app/plan-variants.js';
import { appContext } from './app/context.js';
import { roomState } from './app/plan-space.js';
import { AppState, Display, Selection, Tool, type ToolId } from './app-state-component.js';
import { setPanelActive } from './ui/panel-active.js';
import { drawnSummary, LAYERS, loadShowPrefs, saveShowPrefs } from './app/show-layers.js';
import type { Plan } from './core/plan.js';
import { WHOLE_FLOOR } from './core/finishes.js';
import { formatLength } from './core/units.js';
import { fixtureTop, OBJECT_GROUPS, OBJECT_PRESETS, OBJECT_SLOTS, objectPreset, type ObjectPreset } from './core/fixtures.js';
import { DOOR_SIZES, WINDOW_SIZES, windowSize } from './core/openings.js';
import { swapFixture } from './core/ops.js';
import { ObjectPicker } from './ui/object-picker.js';
import { WorkspaceSystem } from './workspace.js';
import { OneEuroFilter } from './ui/one-euro.js';
import { nextStartOverDeadline } from './core/start-over-confirmation.js';

const ABOVE_WRIST_M = 0.14;
/** The wrist menu holds still this long after a press ends, ms. */
const PRESS_HOLD_MS = 200;
/** Wrist menu holds (presses), per perf window. */
export const menuWork = { holds: 0 };
/** The wrist menu faces this far below the middle of the eyes, meters. */
const AIM_BELOW_EYES_M = 0.15;

type GroupId = 'add' | 'measure' | 'view' | 'room';

/**
 * Dock groups and their tools. Room: getting the real room in and lined up.
 * Add: things to place (picking one closes the picker). View: how things
 * show. Select toggles editing. Cut-out, Remove, Move and Thickness live
 * on the selected item.
 */
const GROUPS: Record<GroupId, ToolId[]> = {
  room: [Tool.Ceiling, Tool.Align, Tool.Scan],
  add: [Tool.Walls, Tool.RealWall, Tool.Doors, Tool.RealDoor, Tool.Windows, Tool.Rooms, Tool.Place, Tool.HideArea],
  measure: [Tool.Measure, Tool.Size],
  view: [],
};
/** Tools whose picker closes once picked: you go straight to placing. */
const PLACE_TOOLS = new Set<string>(GROUPS.add);

function groupOf(tool: string): GroupId | null {
  for (const g of Object.keys(GROUPS) as GroupId[]) if ((GROUPS[g] as string[]).includes(tool)) return g;
  return null;
}

const TOOL_BUTTONS: [string, ToolId, string][] = [
  ['tool-walls', Tool.Walls, 'Pinch where the wall starts, then each corner. Tap Done when finished.'],
  ['tool-doors', Tool.Doors, 'Point at a wall and pinch to add a door.'],
  ['tool-windows', Tool.Windows, 'Point at a wall and pinch to add a window.'],
  ['tool-align', Tool.Align, 'Fitting the plan to your Quest room. If it cannot, pinch two real corners, far apart.'],
  ['tool-realwall', Tool.RealWall, 'Pinch a real wall to trace it. At an opening, pinch the part above it.'],
  ['tool-realdoor', Tool.RealDoor, 'Point through a real doorway and pinch.'],
  ['tool-cutout', Tool.Cutout, 'Pinch two corners of the hole on a real wall.'],
  ['tool-size', Tool.Size, 'Point at the middle of an object and pinch to get its size.'],
  ['tool-measure', Tool.Measure, 'Pinch two points to measure between them.'],
  ['tool-rooms', Tool.Rooms, 'Aim inside the walls. Pinch an outlined room to name it or change its floor.'],
  ['tool-ceiling', Tool.Ceiling, 'Point up at the ceiling or a joist and pinch to set the ceiling height.'],
  ['tool-scan', Tool.Scan, 'Line the photo scan up with the real walls.'],
];

const DISPLAYS = [[Display.Ghost, 'see-through'], [Display.Cutaway, 'cut at waist height'], [Display.Solid, 'solid']] as const;

const GROUP_HINTS: Record<GroupId, string> = {
  room: 'Setup: match the plan to your real room.',
  add: 'Add: pick what to place.',
  measure: 'Distance is between two points. Object size is for one thing.',
  view: 'View: only changes what you see, not the plan.',
};
const HINTS = new Map<string, string>(TOOL_BUTTONS.map(([, t, h]) => [t, h]));
// Build the wrist captions once. The same preset drives the placement tool.
function objectCaption(preset: ObjectPreset): string {
  if (preset.shape === 'soffit') return 'Soffit · Pinch each end under a duct or beam';
  if (preset.shape === 'point') {
    const surface = preset.surface === 'floor-or-wall' ? 'floor or wall' : preset.surface;
    const height = typeof preset.elevation === 'number' && preset.elevation > 0
      ? ' - ' + formatLength(preset.elevation) + ' high' : '';
    return preset.label + ' - ' + surface + height;
  }
  const { width, depth, height } = preset.dimensions;
  if (preset.shape === 'rect') return preset.label + ' - wall - ' + width + ' x ' + height + ' in';
  if (height === 'joists') return preset.label + ' - ' + width + ' x ' + depth + ' in - floor to joists';
  return preset.label + ' - floor - ' + width + ' x ' + depth + ' x ' + height + ' in';
}

const OBJECT_HINTS: Record<ObjectPreset['shape'], string> = {
  point: 'Point at the matching surface and pinch.',
  rect: 'Point at a wall and pinch.',
  box: 'Aim at the floor. Flick the right stick to turn 15°. Pinch to place.',
  soffit: 'Pinch under a duct or beam at each end.',
};

function activeObject(app: Entity, tool: string): ObjectPreset | undefined {
  const preset = objectPreset(app.getValue(AppState, 'objectPreset'));
  return tool === Tool.Place ? preset : undefined;
}

function toolHint(app: Entity, tool: string): string | undefined {
  const preset = activeObject(app, tool);
  return preset ? `${preset.label}. ${OBJECT_HINTS[preset.shape]}` : HINTS.get(tool);
}
const TOOL_NAMES: Record<string, string> = {
  [Tool.HideArea]: 'Hide',
  walls: 'Wall',
  doors: 'Door',
  windows: 'Window',
  select: 'Select',
  delete: 'Delete',
  realwall: 'Trace wall',
  realdoor: 'Real door',
  measure: 'Distance',
  size: 'Object size',
  align: 'Line up plan',
  rooms: 'Room',
  ceiling: 'Ceiling height',
  scan: 'Line up scan',
  cutout: 'Cut-out',
  place: 'Place',
};
const ERROR_NOTICE = 'Something went wrong, but the app kept going. On the page, Copy debug report shows what.';
const WELCOME = 'Raise your left wrist for the menu.';

/** Door sizes the menu cycles through: width in inches, door or plain opening. */
const TRACKED_MIN_Y = 0.2;
/** The dock opens when your left wrist is within this angle of where you look, and closes past the second. */
const SHOW_DEG = 40;
const HIDE_DEG = 55;
/** How long a hint stays up when the dock is closed, seconds. */

/**
 * Main menu: floats above the left hand or controller in AR (in front of you
 * when the left input is not tracked) and is hidden on the flat page.
 */
export class MenuSystem extends createSystem({
  app: { required: [AppState] },
}) {
  // Use the effective plan so preview edits and undo refresh the wrist too.
  private objectSummary(plan: Plan, id: string): string {
    if (this.summaryPlan === plan && this.summaryId === id) return this.summaryText;
    this.summaryPlan = plan;
    this.summaryId = id;
    const f = plan.fixtures.find(item => item.id === id);
    if (!f) return this.summaryText = '';
    const name = (f.label || f.category).trim().replace(/\s+/g, ' ').slice(0, 24);
    const title = f.locked ? name + ' (locked)' : name;
    const size = f.shape === 'point'
      ? formatLength(f.z) + ' above floor'
      : [f.width, f.depth, fixtureTop(plan, f) - f.z].map(n => formatLength(n)).join(' x ');
    return this.summaryText = title + '  /  ' + size;
  }

  private summaryPlan?: Plan;
  private summaryId = '';
  private summaryText = '';
  private lastSelectTool = '';
  private panel: Entity | undefined;
  private target = new Vector3();
  // Position uses meters, so beta 6.5 is 0.65 per decimeter/second.
  private readonly filterX = new OneEuroFilter();
  private readonly filterY = new OneEuroFilter();
  private readonly filterZ = new OneEuroFilter();
  private placed = false;
  private readonly dockReveal = new PanelReveal();
  private readonly dockScale = new Vector3();
  private readonly dockAnchor = new Vector3();
  private askAIActive = false;
  private holdUntil = 0;
  private statusText = '';
  private status: UIKit.Text | null | undefined;
  private toolBtns: [ToolId, UIKit.Component | null | undefined][] = [];
  private groupBtns: [GroupId, UIKit.Component | null | undefined][] = [];
  private strips: [GroupId, UIKit.Component | null | undefined][] = [];
  /** Group whose strip is showing (stays open when its tool is switched off). */
  private group: GroupId | null = null;
  private stripsHidden = false;
  private hasScan: boolean | null = null;
  private scanStep: boolean | null = null;
  private hasHiddenRegions: boolean | null = null;
  private lastDoorPreset = -1;
  private shown: boolean | null = null;
  private lastTool = '';
  private showNewRun = false;
  private showPlacement = false;
  private lastPreset?: ObjectPreset;
  private lastDisplay = '';
  private grip = new Vector3();
  private head = new Vector3();
  private headQuat = new Quaternion();
  private fwd = new Vector3();
  private toWrist = new Vector3();
  /** Dock open (wrist raised into view). */
  private open = false;
  private hints!: DimensionHUD;
  /** Small label over the left wrist while the dock is closed: the current tool, and how to open the menu. */
  private readonly hintPos = new Vector3();
  private errorsSeen = debugLog.version;
  private noticeAt = -Infinity;
  private wasXR = false;

  private doc: UIKitMLAsset | undefined;
  private prefsLoaded = false;
  /** Show toggles as last drawn on the buttons. */
  private shownKey = '';
  private walkthrough = false;
  private compareHintPending = false;
  private compareHintUntil = 0;
  private compareResultUntil = 0;
  private layoutChip = '';
  private layoutReturn: ToolId = Tool.Select;
  private reviewKey = '';
  private reviewCountKey = '';
  private undoAvailable?: boolean;
  private redoAvailable?: boolean;
  private backgroundAI = '';
  private objectPicker = false;
  private lastWindow = '';
  private readonly recentObjects: ObjectPreset[] = [];
  private objects?: ObjectPicker;
  private objectsPlan?: Plan;
  private swapShown = '';
  private objectCaptionShown = '';
  private drawnVersion = -1;

  init(): void {
    this.hints = new DimensionHUD(2, document, 1);
    this.hints.root.name = 'Hints';
    this.hints.root.children[0]!.name = 'WristChip';
    this.hints.root.children[1]!.name = 'HintToast';
    const hintEntity = this.world.createTransformEntity(this.hints.root);
    this.cleanupFuncs.push(() => {
      this.hints.dispose();
      hintEntity.dispose();
    });
    this.panel = this.world.getSceneEntity('menu');
    const dock = this.panel?.object3D;
    if (dock) {
      this.dockScale.copy(dock.scale);
      this.cleanupFuncs.push(() => dock.scale.copy(this.dockScale));
    }
    // The wrist menu is the right hand's: the left ray passes through its own wrist menu and its pinch
    // flickers as the hand moves, so left pointers neither hit-test, hover, press nor click it.
    const left = this.input.xr.multiPointers.left;
    if (this.panel?.object3D)
      this.panel.object3D.pointerEventsType = (id: number) =>
        id !== left.getPointer('ray').id && id !== left.getPointer('touch').id;
    // Hold still from the moment of a press, so it lands where it aimed.
    const onDown = () => {
      menuWork.holds++;
      this.holdUntil = performance.now() + PRESS_HOLD_MS;
    };
    this.panel?.object3D?.addEventListener('pointerdown', onDown);
    this.cleanupFuncs.push(() => this.panel?.object3D?.removeEventListener('pointerdown', onDown));
    const doc = this.world.getSceneObject<UIKitMLAsset>('menu');
    this.doc = doc;
    this.status = doc?.getElementById<UIKit.Text>('menu-status');
    // Name every control so tests can press them by id.
    for (const id of [
      'group-room',
      'group-add',
      'group-view',
      'group-measure',
      'tool-walls',
      'tool-doors',
      'tool-windows',
      'finish',
      'tool-realwall',
      'tool-realdoor',
      'cutout-shape',
      'tool-size',
      'tool-measure',
      'tool-ceiling',
      'tool-align',
      'align-reset',
      'align-corners',
      'start-over',
      'import-room',
      'tool-rooms',
      'tool-objects',
      'tool-scan',
      'view-scan',
      'tool-done',
      'undo',
      'redo',
      ...Object.values(LAYERS).map((l) => l.button),
    ]) {
      const el = doc?.getElementById(id);
      if (el) el.name = id;
    }

    const on = (id: string, fn: () => void) => {
      const el = doc?.getElementById(id);
      if (el) el.name = id;
      const click = () => {
        this.holdUntil = performance.now() + PRESS_HOLD_MS;
        feedback.unlock();
        fn();
      };
      el?.addEventListener('click', click);
      this.cleanupFuncs.push(() => el?.removeEventListener('click', click));
    };
    const session = appContext().session;
    this.cleanupFuncs.push(() => session.stopComparing());
    for (const g of Object.keys(GROUPS) as GroupId[]) {
      this.groupBtns.push([g, doc?.getElementById(`group-${g}`)]);
      this.strips.push([g, doc?.getElementById(`strip-${g}`)]);
      on(`group-${g}`, () =>
        this.withApp((app) => {
          // Browsing never changes the active tool.
          if (this.group === g) {
            this.setGroup(null);
            this.setObjectPicker(false);
            return;
          }
          // Opening a group only shows its tools: nothing changes what a pinch
          // does until you tap one. The tool you were using stays on (checking
          // another group's settings doesn't interrupt an edit).
          this.setObjectPicker(false);
          this.setGroup(g);
          const now = app.getValue(AppState, 'tool') ?? Tool.None;
          if (groupOf(now) !== g)
            say(
              app,
              now === Tool.None || now === Tool.Select
                ? GROUP_HINTS[g]
                : `${GROUP_HINTS[g]} ${TOOL_NAMES[now] ?? now} stays on until you pick one.`,
            );
        }),
      );
    }
    for (const [id, tool] of TOOL_BUTTONS) {
      this.toolBtns.push([tool, doc?.getElementById(id)]);
      // Tapping the tool already on keeps it on and repeats how it works
      // (Measure, on its own, toggles). Picking something to add closes the
      // picker: you are placing it.
      on(id, () =>
        this.withApp((app) => {
          const now = app.getValue(AppState, 'tool');
          if ((tool === Tool.Measure || tool === Tool.Size) && now === tool) return this.setTool(app, Tool.Select);
          this.setTool(app, tool);
          // Align starts by fitting the plan to Space Setup (see AlignmentSystem).
          if (tool === Tool.Align && now !== Tool.Align) app.setValue(AppState, 'realignRequested', true);
          if (PLACE_TOOLS.has(tool)) this.setGroup(null);
        }),
      );
    }
    on('tool-select', () =>
      this.withApp((app) => {
        this.setGroup(null);
        this.setObjectPicker(false);
        const next = app.getValue(AppState, 'tool') === Tool.Select ? Tool.None : Tool.Select;
        this.setTool(app, next);
        if (next === Tool.Select) say(app, 'Point at any wall, door or object and pinch to edit.');
      }),
    );
    on('tool-done', () => this.withApp((app) => {
      const cancelRecovery = !roomState.ready && app.getValue(AppState, 'tool') === Tool.Align;
      this.setTool(app, cancelRecovery ? Tool.None : Tool.Select);
    }));
    // Fit the whole plan onto Space Setup's walls (moves the plan's place, not the plan).
    on('view-scan', () =>
      this.withApp((app) => {
        const shown = !app.getValue(AppState, 'scanShown');
        app.setValue(AppState, 'scanShown', shown);
        saveShowPrefs(app);
        say(app, shown ? 'Photo scan: shown.' : 'Photo scan: hidden.');
      }),
    );
    // View > Show: hide a layer; it still shows while you edit it, and for what you select.
    for (const l of Object.values(LAYERS)) {
      on(l.button, () =>
        this.withApp((app) => {
          const shown = !(app.getValue(AppState, l.field) ?? true);
          app.setValue(AppState, l.field, shown);
          saveShowPrefs(app);
          say(
            app,
            l.field === 'showHiddenRegions'
              ? shown
                ? 'Visual hide enabled. Physical objects remain.'
                : 'All hidden objects restored to passthrough.'
              : shown
                ? `${l.label}: shown.`
                : `${l.label}: hidden. They still show while you edit them, or for the one you select.`,
          );
        }),
      );
    }
    on('wall-planned', () => this.withApp((app) => this.setTool(app, Tool.Walls)));
    on('door-planned', () => this.withApp((app) => this.setTool(app, Tool.Doors)));
    for (const [i, id] of ['door-30', 'door-32', 'door-36', 'door-open'].entries()) {
      const preset = DOOR_SIZES[i]!;
      on(id, () =>
        this.withApp((app) => {
          app.setValue(AppState, 'doorWidth', preset.width);
          app.setValue(AppState, 'doorIsDoor', preset.door);
          this.setTool(app, Tool.Doors);
          this.setGroup(null);
          say(app, `${preset.label}. Point at a wall and pinch to place it.`);
        }),
      );
    }
    on('tool-objects', () => this.setObjectPicker(true));
    on('objects-ask', () =>
      this.withApp((app) => {
        this.setGroup(null);
        app.setValue(AppState, 'selectedKind', Selection.None);
        app.setValue(AppState, 'selectedId', '');
        this.world.getSystem(WorkspaceSystem)?.openFromInspector(app, 'Make me ');
      }),
    );
    // Back from a swap leaves the item as it is.
    on('objects-back', () => (this.swapShown ? this.setGroup(null) : this.setObjectPicker(false)));
    for (const size of WINDOW_SIZES)
      on('window-' + size.id, () =>
        this.withApp((app) => {
          app.setValue(AppState, 'windowSize', size.id);
          this.setTool(app, Tool.Windows);
          this.setGroup(null);
          say(app, size.hint ?? `${size.width} x ${size.height} in window. Point at a wall and pinch to place it.`);
        }),
      );
    for (const group of OBJECT_GROUPS)
      on(`objects-${group}`, () => {
        this.objects?.open(group);
        this.setObjectPicker(true);
      });
    this.objects = new ObjectPicker(doc);
    this.cleanupFuncs.push(() => this.objects?.dispose());
    for (let i = 0; i < OBJECT_SLOTS; i++)
      on(`obj-${i}`, () => {
        const preset = this.objects?.preset(i);
        if (preset) this.chooseObject(preset);
      });
    for (const index of [0, 1]) {
      on('recent-' + index, () => {
        const preset = this.recentObjects[index];
        if (preset) this.chooseObject(preset);
      });
    }
    const openWorkspace = () =>
      this.withApp((app) => {
        app.setValue(AppState, 'settingsOpen', false);
        app.setValue(AppState, 'tool', Tool.Workspace);
        app.setValue(AppState, 'workspaceOpen', true);
        app.setValue(AppState, 'workspaceMarking', false);
        app.setValue(AppState, 'workspaceCamera', false);
        this.setGroup(null);
      });
    on('ask-ai', () =>
      this.withApp((app) => {
        if (app.getValue(AppState, 'workspaceOpen') && app.getValue(AppState, 'tool') === Tool.Workspace) {
          this.setTool(app, Tool.Select);
          return;
        }
        openWorkspace();
      }),
    );
    on('ai-background-finish', () => this.withApp((app) => app.setValue(AppState, 'workspaceVoiceCommand', 'finish')));
    on('ai-background-stop', () => this.withApp((app) => app.setValue(AppState, 'workspaceVoiceCommand', 'stop')));
    on('hide-area', () =>
      this.withApp((app) => {
        this.setTool(app, Tool.HideArea);
        this.setGroup(null);
        if (app.getValue(AppState, 'tool') === Tool.HideArea)
          say(app, 'Point at the floor by the thing you want to hide, then pinch.');
      }),
    );
    on('ai-mark-done', () => this.withApp((app) => app.setValue(AppState, 'workspaceMarking', false)));
    on('ai-camera-cancel', () => this.withApp((app) => app.setValue(AppState, 'workspaceCamera', false)));
    on('proposal-revise', openWorkspace);
    on('proposal-room', () => this.withApp((app) => {
      const { review, store } = appContext().session;
      if (!review.isCurrent(store.plan)) return;
      if (app.getValue(AppState, 'tool') === Tool.Walkthrough) {
        // Edits belong to the proposed layout, even if the last view was Before.
        if (review.previewCompareMode === 'before') runProposalAction(app, 'compare');
        app.setValue(AppState, 'tool', Tool.Select);
      } else viewProposalInRoom(app);
    }));
    for (const action of PROPOSAL_ACTIONS)
      on(`proposal-${action}`, () =>
        this.withApp((app) => {
          const message = runProposalAction(app, action);
          if (message) statusBus.confirm(message, performance.now());
        }),
      );
    // Start over: a separate press within the confirmation window confirms.
    on('start-over', () =>
      this.withApp((app) => {
        const now = performance.now();
        const label = this.doc?.getElementById<UIKit.Text>('start-over-label');
        this.startOverDeadline = nextStartOverDeadline(this.startOverDeadline, now);
        if (this.startOverDeadline) {
          label?.setProperties({ text: 'Press again to erase' });
          say(app, 'Start over erases the plan, your saved layouts and the photo scan. Press Start over again to do it.');
          return;
        }
        label?.setProperties({ text: 'Start over' });
        app.setValue(AppState, 'startOverRequested', true);
      }),
    );
    on('align-corners', () => this.withApp(app => {
      if (roomState.ready || appContext().session.store.plan.reference)
        app.setValue(AppState, 'cornerAlignRequested', true);
    }));
    on('align-reset', () =>
      this.withApp((app) => {
        if (!roomState.ready) return;
        appContext().session.store.edit('Clear reference corners', (d) => {
          d.reference = null;
        });
        app.setValue(AppState, 'cornerAlignRequested', true);
        say(app, 'Reference corners cleared. Pinch two real corners, at least 3 ft apart, to set new ones.');
      }),
    );
    on('import-room', () =>
      this.withApp((app) => {
        app.setValue(AppState, 'importRequested', true);
        say(app, 'Importing the walls Quest saved...');
      }),
    );
    on('cutout-shape', () =>
      this.withApp((app) => {
        const free = app.getValue(AppState, 'cutoutShape') !== 'free';
        app.setValue(AppState, 'cutoutShape', free ? 'free' : 'rect');
        app.setValue(AppState, 'tool', Tool.Cutout);
        this.doc
          ?.getElementById<UIKit.Text>('cutout-shape-label')
          ?.setProperties({ text: free ? 'Shape: any' : 'Shape: rectangle' });
        say(
          app,
          free
            ? 'Any shape: pinch each corner, then the first corner again to close it.'
            : 'Rectangle: pinch two opposite corners.',
        );
      }),
    );
    on('finish', () => this.withApp((app) => app.setValue(AppState, 'finishRequested', true)));
    for (const id of ['undo', 'preview-undo'])
      on(id, () =>
        this.withApp((app) => {
          const editor = editTarget(), before = editor.plan;
          const label = editor.undo();
          if (label) syncFurnitureSelection(app, before, editor.plan);
          const message = label && app.getValue(AppState, 'tool') === Tool.Walls && app.getValue(AppState, 'chain')
            ? 'Wall undone. Pick a replacement corner or Redo.'
            : label ? `Undid: ${label}` : 'Nothing to undo.';
          statusBus.confirm(message, performance.now());
          say(app, message);
        }),
      );
    for (const id of ['redo', 'preview-redo'])
      on(id, () =>
        this.withApp((app) => {
          const editor = editTarget(), before = editor.plan;
          const label = editor.redo();
          if (label) syncFurnitureSelection(app, before, editor.plan);
          const message = label && app.getValue(AppState, 'tool') === Tool.Walls && app.getValue(AppState, 'chain')
            ? 'Wall restored. Pick the next corner.'
            : label ? `Redid: ${label}` : 'Nothing to redo.';
          statusBus.confirm(message, performance.now());
          say(app, message);
        }),
      );
    on('view-tour', () => this.withApp(app => {
      if (!roomState.ready || interaction.objectDrag || app.getValue(AppState, 'workspaceVoiceState') ||
          session.comparison || session.review.activeProposal || keyboardVisible())
        return say(app, 'Finish the current action before starting a walkthrough.', 'error');
      this.layoutReturn = app.getValue(AppState, 'tool') === Tool.None ? Tool.None : Tool.Select;
      app.setValue(AppState, 'workspaceOpen', false);
      app.setValue(AppState, 'workspaceCamera', false);
      app.setValue(AppState, 'workspaceMarking', false);
      app.setValue(AppState, 'tourView', 'design');
      app.setValue(AppState, 'tool', Tool.Walkthrough);
      statusBus.clearTransient();
    }));
    on('tour-toggle', () => this.withApp(app => {
      if (app.getValue(AppState, 'tool') !== Tool.Walkthrough || !app.getValue(AppState, 'tourView')) return;
      this.switchTour(app);
      feedback.emit('detent', 'right');
    }));
    on('tour-done', () => this.withApp(app => {
      if (!app.getValue(AppState, 'tourView')) return;
      app.setValue(AppState, 'tourView', '');
      app.setValue(AppState, 'tool', this.layoutReturn);
    }));
    on('view-layouts', () => this.withApp(app => {
      if (!roomState.ready || interaction.objectDrag || app.getValue(AppState, 'workspaceVoiceState'))
        return say(app, 'Finish setup or the current action first.', 'error');
      try {
        session.compareLayouts();
        this.layoutReturn = app.getValue(AppState, 'tool') === Tool.None ? Tool.None : Tool.Select;
        app.setValue(AppState, 'workspaceOpen', false);
        app.setValue(AppState, 'workspaceCamera', false);
        app.setValue(AppState, 'workspaceMarking', false);
        app.setValue(AppState, 'tool', Tool.Walkthrough);
        statusBus.clearTransient();
        this.paintLayout();
      } catch (error) {
        say(app, error instanceof Error ? error.message : 'Cannot compare layouts.', 'error');
      }
    }));
    for (const direction of [-1, 1] as const)
      on(direction < 0 ? 'layout-prev' : 'layout-next', () => {
        session.comparison?.step(direction);
        this.paintLayout();
      });
    on('layout-compare', () => {
      session.comparison?.compare();
      this.paintLayout();
    });
    on('layout-copy', () => this.withApp(app => {
      if (!session.comparison || session.comparison.choice) return;
      try {
        const saved = session.saveCurrentCopy();
        app.setValue(AppState, 'tool', this.layoutReturn);
        const message = 'Saved ' + saved.name + '. Keep editing your current layout.';
        statusBus.confirm(message, performance.now());
        say(app, message, 'done');
      } catch (error) {
        say(app, error instanceof Error ? error.message : 'Could not save a copy.', 'error');
      }
    }));
    on('layout-done', () => this.withApp(app => {
      session.stopComparing();
      app.setValue(AppState, 'tool', this.layoutReturn);
    }));
    on('layout-open', () => this.withApp(app => {
      const choice = session.comparison?.choice;
      if (!choice) return;
      try {
        const name = session.openLayoutVariant(choice.id);
        app.setValue(AppState, 'selectedKind', Selection.None);
        app.setValue(AppState, 'selectedId', '');
        app.setValue(AppState, 'tool', Tool.Select);
        say(app, 'Opened ' + name + '.', 'done');
      } catch (error) {
        say(app, error instanceof Error ? error.message : 'Could not open layout.', 'error');
      }
    }));
    on('open-settings', () =>
      this.withApp((app) => {
        this.setTool(app, Tool.None);
        app.setValue(AppState, 'settingsOpen', true);
        this.setGroup(null);
      }),
    );
    for (const [look, name] of DISPLAYS)
      on('display-' + look, () =>
        this.withApp((app) => {
          app.setValue(AppState, 'display', look);
          say(app, `Planned walls: ${name}.`);
        }),
      );
    // One finish for the whole floor, picked in the same panel as a room's.
    on('tool-floors', () => this.withApp((app) => {
      this.setObjectPicker(false);
      app.setValue(AppState, 'workspaceOpen', false);
      app.setValue(AppState, 'tool', Tool.Select);
      app.setValue(AppState, 'selectedKind', Selection.Floor);
      app.setValue(AppState, 'selectedId', WHOLE_FLOOR);
      say(app, 'Pick a finish for the whole floor.');
    }));
  }

  private switchTour(app: Entity): void {
    app.setValue(AppState, 'tourView', app.getValue(AppState, 'tourView') === 'design' ? 'room' : 'design');
    this.compareHintPending = false;
    this.compareHintUntil = 0;
    this.compareResultUntil = performance.now() + 1100;
  }

  private paintLayout(): void {
    const tour = appContext().session.comparison;
    if (!tour) return;
    const choice = tour.choice;
    this.layoutChip = choice ? 'Saved ' + tour.number + '/' + tour.count : 'Current';
    const title = this.layoutChip + ' - ' + variantName(choice?.name ?? tour.currentName, 32);
    this.doc?.getElementById<UIKit.Text>('layout-title')?.setProperties({ text: title });
    this.doc?.getElementById<UIKit.Text>('layout-compare-label')?.setProperties({ text: choice ? 'Show current' : 'Show saved' });
    this.doc?.getElementById('layout-navigation')?.setProperties({ display: tour.count ? 'flex' : 'none' });
    this.doc?.getElementById('layout-open')?.setProperties({ display: choice ? 'flex' : 'none' });
    this.doc?.getElementById('layout-copy')?.setProperties({ display: choice ? 'none' : 'flex' });
    for (const id of ['layout-prev', 'layout-next'])
      this.doc?.getElementById(id)?.setProperties({ display: tour.count > 1 ? 'flex' : 'none' });
  }

  private openPanels?: OpenPanels;

  private setTool(app: Entity, tool: ToolId): void {
    // While the plan's place is being restored (or is lost) only Align can work: it places the plan.
    if (!roomState.ready && tool !== Tool.None && tool !== Tool.Align) {
      say(
        app,
        roomState.status === 'lost'
          ? 'First put the plan back in place: Setup > Line up plan.'
          : 'One moment: finding where your plan is in this room.',
      );
      return;
    }
    app.setValue(AppState, 'settingsOpen', false);
    app.setValue(AppState, 'tool', tool);
    if (tool === Tool.None) {
      app.setValue(AppState, 'selectedKind', Selection.None);
      app.setValue(AppState, 'selectedId', '');
    }
    app.setValue(AppState, 'workspaceOpen', false);
    app.setValue(AppState, 'workspaceMarking', false);
    app.setValue(AppState, 'workspaceCamera', false);
    say(
      app,
      tool === Tool.None
        ? 'Walk around. Tap Edit to change things.'
        : tool === Tool.Select
          ? 'Point at anything to select it.'
          : (toolHint(app, tool) ?? ''),
    );
  }

  private chooseObject(preset: ObjectPreset): void {
    this.withApp(app => {
      const swap = app.getValue(AppState, 'swapFixture') ?? '';
      if (swap) {
        if (preset.shape !== 'box' && preset.shape !== 'rect') return say(app, 'That is not a piece you can swap in. Pick another.');
        const store = editTarget(), before = store.plan;
        store.edit(`Swap for ${preset.label}`, (d) => swapFixture(d, swap, preset));
        // A refused edit says why itself; keep the picker open to choose again.
        if (store.plan === before) return;
        this.setGroup(null);
        say(app, `Swapped for ${preset.label.toLowerCase()}.`, 'done');
        return;
      }
      if (!roomState.ready) {
        this.setTool(app, Tool.Place); // Same alignment hint as other placement tools.
        return;
      }
      this.objects?.open(preset.group);
      const previous = this.recentObjects.indexOf(preset);
      if (previous !== -1) this.recentObjects.splice(previous, 1);
      this.recentObjects.unshift(preset);
      if (this.recentObjects.length > 2) this.recentObjects.pop();
      app.setValue(AppState, 'objectPreset', preset.id);
      this.setTool(app, Tool.Place);
      this.setGroup(null);
    });
  }

  private showRecentObjects(): void {
    const visible = this.group === 'add' && !this.objectPicker && this.recentObjects.length > 0;
    this.doc?.getElementById('object-recent')?.setProperties({ display: visible ? 'flex' : 'none' });
    if (!visible) return;
    for (let i = 0; i < 2; i++) {
      const preset = this.recentObjects[i];
      this.doc?.getElementById('recent-' + i)?.setProperties({ display: preset ? 'flex' : 'none' });
      if (preset) this.doc?.getElementById<UIKit.Text>('recent-label-' + i)?.setProperties({ text: preset.label });
    }
  }

  private updateObjectCaption(): void {
    const hit = panelPointers.hits.right;
    const preset = hit.owner?.id === 'menu' ? this.objects?.presetAt(hit.target) : undefined;
    const caption = preset ? objectCaption(preset)
      : this.swapShown ? 'Pick what to put in its place.'
      : this.objects?.group === 'yours' && !this.objects.preset(0) ? 'Things you make with Ask AI are kept here. Tap below to make one.'
      : 'Point at an object for details.';
    if (this.objectCaptionShown === caption) return;
    this.objectCaptionShown = caption;
    this.doc?.getElementById<UIKit.Text>('object-description')?.setProperties({ text: caption });
  }

  private setObjectPicker(open: boolean): void {
    this.objectPicker = open;
    this.showRecentObjects();
    this.doc?.getElementById('object-presets')?.setProperties({ display: open ? 'flex' : 'none' });
    // The picker takes the place of the other things to add.
    this.strips.find(([id]) => id === 'add')?.[1]?.setProperties({ display: this.group === 'add' && !open ? 'flex' : 'none' });
    this.doc?.getElementById('tool-objects')?.setProperties({ variant: open ? 'primary' : 'secondary' } as never);
    if (!open) return;
    this.doc?.getElementById('objects-ask')?.setProperties({ display: this.swapShown ? 'none' : 'flex' });
    this.objectsPlan = appContext().session.displayPlan;
    this.objects?.show(this.objectsPlan);
  }

  private setGroup(g: GroupId | null): void {
    if (g !== 'room') this.cancelStartOver();
    this.group = g;
    if (g !== 'add') {
      this.setObjectPicker(false);
      this.withApp((app) => app.setValue(AppState, 'swapFixture', ''));
    }
    else this.showRecentObjects();
    for (const [id, btn] of this.groupBtns)
      btn?.setProperties({ variant: id === g ? 'primary' : 'secondary' } as never);
    for (const [id, strip] of this.strips) strip?.setProperties({ display: id === g ? 'flex' : 'none' });
  }

  private withApp(fn: (app: Entity) => void): void {
    const app = this.queries.app.entities.values().next().value;
    if (app) fn(app);
  }

  private seenBlocked = 0;
  /** Deadline of a pending confirmation; zero means disarmed. */
  private startOverDeadline = 0;
  private cancelStartOver(): void {
    if (!this.startOverDeadline) return;
    this.startOverDeadline = 0;
    this.doc?.getElementById<UIKit.Text>('start-over-label')?.setProperties({ text: 'Start over' });
  }
  private saveFailedShown = false;
  private canResetAlign = false;
  private cornerAction = 'unset';

  update(delta: number): void {
    if (!this.stripsHidden) {
      this.stripsHidden = true;
      this.setGroup(null);
    }
    const app = this.queries.app.entities.values().next().value;
    if (!app || !this.panel?.object3D) return;
    if (!this.prefsLoaded) {
      this.prefsLoaded = true;
      loadShowPrefs(app);
    }
    const swap = app.getValue(AppState, 'swapFixture') ?? '';
    if (swap !== this.swapShown) {
      this.swapShown = swap;
      const f = swap ? appContext().session.displayPlan.fixtures.find((x) => x.id === swap) : undefined;
      if (f) {
        this.setGroup('add');
        const like = OBJECT_PRESETS.find((p) => 'assetId' in p && p.assetId === f.assetId) ?? OBJECT_PRESETS.find((p) => p.category === f.category);
        if (like) this.objects?.open(like.group);
        this.setObjectPicker(true);
      }
    }
    if (this.objectPicker) {
      const shown = appContext().session.displayPlan;
      if (this.objectsPlan !== shown) {
        const changed = this.objectsPlan?.models !== shown.models || (this.objects?.group === 'yours' && this.objectsPlan?.fixtures !== shown.fixtures);
        this.objectsPlan = shown;
        if (changed) this.objects?.show(shown);
      }
      this.objects?.update();
    }
    const sum = drawnSummary();
    if (sum.version !== this.drawnVersion) {
      this.drawnVersion = sum.version;
      app.setValue(AppState, 'layersDrawn', sum.text);
    }
    let shownKey = app.getValue(AppState, 'scanShown') ? '1' : '0';
    for (const l of Object.values(LAYERS)) shownKey += app.getValue(AppState, l.field) ? '1' : '0';
    if (shownKey !== this.shownKey) {
      this.shownKey = shownKey;
      const scanOn = !!app.getValue(AppState, 'scanShown');
      this.doc?.getElementById('view-scan-track')?.setProperties({
        backgroundColor: scanOn ? PALETTE.accent : PALETTE.pressed,
        justifyContent: scanOn ? 'flex-end' : 'flex-start',
      });
      for (const l of Object.values(LAYERS)) {
        const on = !!app.getValue(AppState, l.field);
        this.doc?.getElementById(l.button + '-track')?.setProperties({
          backgroundColor: on ? PALETTE.accent : PALETTE.pressed,
          justifyContent: on ? 'flex-end' : 'flex-start',
        });
      }
    }
    // An edit the plan refused (a door would no longer fit, say): say why.
    // The confirm window ran out: put the label back.
    if (this.startOverDeadline && performance.now() >= this.startOverDeadline) this.cancelStartOver();
    // Saving failed (storage full or blocked): say so once, in the headset too.
    const failed = appContext().session.saveFailed;
    if (failed !== this.saveFailedShown) {
      this.saveFailedShown = failed;
      say(
        app,
        failed
          ? 'Your plan is not being saved (browser storage full or blocked). Export it from the page.'
          : 'Saving your plan again.',
      );
    }
    const blocked = appContext().session.store.blocked;
    if (blocked.count !== this.seenBlocked) {
      this.seenBlocked = blocked.count;
      say(app, blocked.message, 'error');
    }
    const undo = editTarget().canUndo,
      redo = editTarget().canRedo;
    // In a suggestion they are yours only: nothing to show until you change something in it.
    if (undo !== this.undoAvailable || redo !== this.redoAvailable)
      this.doc?.getElementById('review-history')?.setProperties({ display: undo || redo ? 'flex' : 'none' });
    if (undo !== this.undoAvailable) {
      this.undoAvailable = undo;
      this.doc?.getElementById('undo')?.setProperties({ disabled: !undo });
      this.doc?.getElementById('preview-undo')?.setProperties({ disabled: !undo });
    }
    if (redo !== this.redoAvailable) {
      this.redoAvailable = redo;
      this.doc?.getElementById('redo')?.setProperties({ disabled: !redo });
      this.doc?.getElementById('preview-redo')?.setProperties({ disabled: !redo });
    }
    const session = appContext().session;
    const { review, store } = session;
    let walking = app.getValue(AppState, 'tool') === Tool.Walkthrough;
    if (session.comparison && (!walking || !roomState.ready || !this.world.renderer.xr.getSession() || review.activeProposal))
      session.stopComparing();
    const comparing = !!session.comparison;
    let tour = app.getValue(AppState, 'tourView') ?? '';
    if (tour && (!walking || !roomState.ready || !this.world.renderer.xr.getSession() || comparing || review.activeProposal)) {
      app.setValue(AppState, 'tourView', '');
      tour = '';
      if (walking && !comparing) {
        app.setValue(AppState, 'tool', this.layoutReturn);
        walking = false;
      }
    }
    if (walking && !tour && ((!comparing && !review.isCurrent(store.plan)) || !this.world.renderer.xr.getSession())) {
      app.setValue(AppState, 'tool', Tool.Select);
      walking = false;
    }
    const now = performance.now();
    const canCompare = walking && roomState.ready && (!!tour || (session.comparison ? session.comparison.count > 0 : !!review.activeProposal));
    // A fresh room press only. A panel press, grip, or the click entering
    // View room must never double as a comparison.
    if (canCompare && this.walkthrough && interaction.roomPointerActive &&
        interaction.priority === 'room-tool' && !app.getValue(AppState, 'settingsOpen') &&
        !app.getValue(AppState, 'workspaceOpen') && !keyboardVisible() &&
        this.input.xr.getSelectState('right').start) {
      if (tour) {
        this.switchTour(app);
        tour = app.getValue(AppState, 'tourView') ?? '';
      } else if (session.comparison) {
        session.comparison.compare();
        this.paintLayout();
      } else {
        runProposalAction(app, 'compare');
      }
      this.compareHintPending = false;
      this.compareHintUntil = 0;
      this.compareResultUntil = now + 1100;
      feedback.emit('detent', 'right');
    }
    const effectivePlan = session.comparison?.choice?.plan ?? review.effectivePlan(store.plan);
    if (this.walkthrough !== walking) {
      this.compareHintPending = canCompare;
      this.compareHintUntil = this.compareResultUntil = 0;
      this.walkthrough = walking;
      this.doc?.getElementById<UIKit.Text>('proposal-room-label')?.setProperties({ text: walking ? 'Adjust it' : 'Just look' });
    }
    const hasHiddenRegions = effectivePlan.hiddenRegions.length > 0;
    if (hasHiddenRegions !== this.hasHiddenRegions) {
      this.hasHiddenRegions = hasHiddenRegions;
      this.doc?.getElementById('show-hidden-regions')?.setProperties({ display: hasHiddenRegions ? 'flex' : 'none' });
    }
    const marking =
      !!app.getValue(AppState, 'workspaceOpen') &&
      !!app.getValue(AppState, 'workspaceMarking') &&
      app.getValue(AppState, 'tool') === Tool.Workspace;
    const camera =
      !!app.getValue(AppState, 'workspaceOpen') &&
      !!app.getValue(AppState, 'workspaceCamera') &&
      app.getValue(AppState, 'tool') === Tool.Workspace;
    const key = tour || (comparing ? 'layouts' : camera ? 'camera' : marking ? 'marking' : review.activeProposal ? review.previewCompareMode : 'normal');
    const reviewCount = review.changeCount,
      kept = review.keptCount;
    const move = singleFurnitureMove(review.selectedProposal);
    const countKey = reviewCount ? kept + ':' + reviewCount + (move ? ':move' : '') : '';
    if (countKey !== this.reviewCountKey) {
      this.reviewCountKey = countKey;
      this.doc
        ?.getElementById<UIKit.Text>('proposal-apply-label')
        ?.setProperties({ text: move ? 'Apply move' : applyLabel(kept, reviewCount) });
      this.doc?.getElementById('proposal-apply')?.setProperties({ disabled: !kept });
    }
    const reviewDisplay = key + (move ? ':move' : '');
    const reviewChanged = reviewDisplay !== this.reviewKey;
    if (reviewChanged) {
      this.reviewKey = reviewDisplay;
      this.doc?.getElementById<UIKit.Text>('proposal-move-view')?.setProperties({
        text: key === 'before' ? move ? 'Original' : 'Before the change' : move ? 'Proposed move' : 'AI suggestion',
      });
      if (review.activeProposal) statusBus.clearTransient();
      this.doc?.getElementById('dock-tour')?.setProperties({ display: tour ? 'flex' : 'none' });
      if (tour) {
        this.doc?.getElementById<UIKit.Text>('tour-title')?.setProperties({ text: tour === 'room' ? 'Real room' : 'Your design' });
        this.doc?.getElementById<UIKit.Text>('tour-action')?.setProperties({ text: tour === 'room' ? 'Show design' : 'Show real room' });
      }
      this.doc?.getElementById('dock-layouts')?.setProperties({ display: comparing ? 'flex' : 'none' });
      this.doc?.getElementById('dock-normal')?.setProperties({ display: key === 'normal' ? 'flex' : 'none' });
      this.doc
        ?.getElementById('dock-review')
        ?.setProperties({ display: key === 'before' || key === 'after' ? 'flex' : 'none' });
      this.doc?.getElementById('dock-camera')?.setProperties({ display: camera ? 'flex' : 'none' });
      this.doc?.getElementById('dock-marking')?.setProperties({ display: marking ? 'flex' : 'none' });
      this.doc
        ?.getElementById<UIKit.Text>('proposal-compare-label')
        ?.setProperties({ text: key === 'before' ? 'Show after' : 'Show before' });
    }
    const inXR = this.world.visibilityState.peek() !== VisibilityState.NonImmersive;
    const backgroundAI = app.getValue(AppState, 'workspaceAIProgress') ?? '';
    if (backgroundAI !== this.backgroundAI) {
      this.backgroundAI = backgroundAI;
      const recording = app.getValue(AppState, 'workspaceVoiceState') === 'recording';
      this.doc?.getElementById('ai-background-finish')?.setProperties({ display: recording ? 'flex' : 'none' });
      this.doc?.getElementById<UIKit.Text>('ai-background-stop-label')?.setProperties({
        text: recording || backgroundAI === 'Transcribing...' ? 'Cancel' : 'Stop',
      });
      this.doc?.getElementById('ai-background')?.setProperties({ display: backgroundAI ? 'flex' : 'none' });
      this.doc?.getElementById<UIKit.Text>('ai-background-status')?.setProperties({ text: backgroundAI });
    }
    const typing = keyboardVisible();
    if (typing) {
      this.open = false;
      this.holdUntil = 0;
    }
    const moving = interaction.movingObject;
    const visible = inXR && !moving && !typing && !app.getValue(AppState, 'settingsOpen') && this.wristInView();
    if (visible !== this.shown) {
      this.shown = visible;
      app.setValue(AppState, 'menuShown', visible);
      if (visible) this.dockReveal.start();
      else this.panel.object3D.scale.copy(this.dockScale);
      // Only the right hand presses the wrist menu; the left fingertip sits right beside it.
      setPanelActive(this.panel, visible, PokeHand.Right);
    }
    if (!visible) this.cancelStartOver();
    if (visible && this.objectPicker) this.updateObjectCaption();
    if (!inXR) {
      this.wasXR = false;
      this.placed = false;
      this.holdUntil = 0;
      return this.hints.clearFrom(0);
    }
    if (!this.wasXR) {
      // Entering AR: say how to start, once per session.
      this.wasXR = true;
      const warning = appContext().session.loadWarning;
      say(app, warning ?? WELCOME);
      if (warning) statusBus.error(warning, performance.now());
    }
    if (visible) this.place(this.panel.object3D, delta);
    // Shown again later: it appears where it belongs, not eased from where it was.
    else this.placed = false;
    const toolNow = app.getValue(AppState, 'tool') ?? Tool.None;
    const askAIActive = toolNow === Tool.Workspace && !!app.getValue(AppState, 'workspaceOpen');
    if (askAIActive !== this.askAIActive) {
      this.askAIActive = askAIActive;
      this.doc?.getElementById('ask-ai')?.setProperties({ variant: askAIActive ? 'primary' : 'secondary' });
    }
    if (toolNow !== this.lastSelectTool) {
      this.lastSelectTool = toolNow;
      this.doc?.getElementById<UIKit.Text>('select-label')?.setProperties({ text: toolNow === Tool.Select ? 'Done' : 'Edit' });
      this.doc
        ?.getElementById('tool-select')
        ?.setProperties({ variant: toolNow === Tool.Select ? 'primary' : 'secondary' });
    }
    // Frame rate rides on the wrist chip when it is switched on (page: Show frame rate).
    const fps = devPartsOff.has('chip') ? null : debugLog.live.fps;
    const preset = activeObject(app, toolNow);
    const toolName = preset?.label ?? TOOL_NAMES[toolNow] ?? toolNow;
    const cornerStep = app.getValue(AppState, 'cornerStep');
    const chip = moving || visible || typing
      ? ''
      : toolNow === Tool.Align && cornerStep ? (cornerStep === 1 ? 'Corner 1 of 2' : 'Corner 2 of 2')
      : tour ? (tour === 'room' ? 'Real room' : 'Your design')
      : comparing ? this.layoutChip
      : walking ? (key === 'before' ? 'Before' : 'After')
      : camera
        ? 'Camera - raise wrist to cancel'
        : marking
          ? 'Marking - raise wrist for Done'
          : toolNow === Tool.None
            ? 'Menu'
            : `${toolName}  -  menu`;
    this.setChip(!moving && !typing && fps != null ? `${chip}${chip ? '   ' : ''}${fps} fps` : chip);
    // Something threw: say so once (the app keeps running) and where to get the details.
    if (debugLog.version !== this.errorsSeen && now - this.noticeAt > 30000) {
      this.errorsSeen = debugLog.version;
      this.noticeAt = now;
      say(app, ERROR_NOTICE, 'error');
    }
    const message = app.getValue(AppState, 'message') ?? '';
    const changingTool = toolNow !== this.lastTool || preset !== this.lastPreset;
    if (changingTool) statusBus.clearTransient();

    const context = statusBus.context;
    context.modalMode = camera
      ? 'Look at what you want to capture and pinch anywhere. Raise wrist to cancel.'
      : marking
        ? !roomState.ready
          ? 'Put the plan back in place (Setup > Line up plan) before marking.'
          : `${app.getValue(AppState, 'workspaceMarkCount') ?? 0} marks. Point and pinch; hold to draw.`
        : toolNow === Tool.Align || toolNow === Tool.Scan
          ? message || toolHint(app, toolNow)
          : '';
    context.reviewSummary = tour ? 'Point into the room and pinch or press the trigger to switch views.' : comparing
      ? session.comparison?.choice
        ? 'Done returns to your current layout. Opening resets undo.'
        : 'Save a copy to compare after your next edit.'
      : review.activeProposal?.summary ?? '';
    context.toolHint =
      toolNow === Tool.None ? 'Tap Edit to change things, or Add to build.' :
      toolHint(app, toolNow) ?? 'Point at any wall, door or object and pinch to edit.';
    const selection = app.getValue(AppState, 'selectedKind');
    context.selectionSummary =
      (toolNow === Tool.None || toolNow === Tool.Select || toolNow === Tool.Workspace) &&
      selection &&
      selection !== 'none'
        ? selection === Selection.Fixture
          ? this.objectSummary(effectivePlan, app.getValue(AppState, 'selectedId') ?? '')
          : 'Selected ' + selection
        : '';
    const contextual =
      changingTool ||
      message === context.toolHint ||
      /^(Nothing selected|Pinch (an object|two points)|Point at .*select|Walk around|Add: pick)/i.test(message) ||
      (!!review.activeProposal && (reviewChanged || message === context.reviewSummary));
    if (!context.activeDragText) statusBus.observe(message, now, contextual);
    const statusText = statusBus.resolve(now);
    let toast = statusBus.wristToast(now, visible, false, false);
    let toastEnd = 0;
    if (canCompare && !visible && !typing && !app.getValue(AppState, 'settingsOpen') && !toast) {
      if (this.compareHintPending) {
        this.compareHintPending = false;
        this.compareHintUntil = now + 3000;
      }
      toastEnd = Math.max(this.compareHintUntil, this.compareResultUntil);
      if (now < this.compareResultUntil) toast = chip;
      else if (now < this.compareHintUntil) toast = interaction.rightIsHand
        ? 'Pinch in the room to compare'
        : 'Press the right trigger to compare';
    }
    if (statusText !== this.statusText) {
      this.statusText = statusText;
      this.status?.setProperties({ text: statusText });
    }
    if (toast) {
      this.player.head.getWorldPosition(this.head);
      this.player.head.getWorldQuaternion(this.headQuat);
      this.openPanels ??= new OpenPanels(this.world);
      this.hintPos.set(0, toastSlope(this.openPanels.read(this.player.head)) * 0.9, -0.9).applyQuaternion(this.headQuat).add(this.head);
      this.hints.show(1, toast, this.hintPos, 0.046, 0.64);
    } else this.hints.hide(1);
    this.hints.updateScale(this.player.head, delta);
    if (toast && toastEnd > now && toastEnd - now < 180 && !reducedMotion())
      this.hints.setOpacity(1, (toastEnd - now) / 180);
    // Scan controls appear only once a capture is imported (no disabled clutter).
    const hasScan = app.getValue(AppState, 'captureLoaded') ?? false;
    if (hasScan !== this.hasScan) {
      this.hasScan = hasScan;
      this.doc?.getElementById('view-scan')?.setProperties({ display: hasScan ? 'flex' : 'none' });
    }
    // Lining up the capture is Align's last step: offered (to skip to) while aligning.
    const scanStep = hasScan && (toolNow === Tool.Align || toolNow === Tool.Scan);
    if (scanStep !== this.scanStep) {
      this.scanStep = scanStep;
      this.doc?.getElementById('tool-scan')?.setProperties({ display: scanStep ? 'flex' : 'none' });
    }
    const tool = toolNow;
    if (tool !== this.lastTool || preset !== this.lastPreset) {
      const from = this.lastTool;
      this.lastTool = tool;
      this.lastPreset = preset;
      // Follow tool changes from anywhere (keys, tests, other systems). Align
      // ends itself with a message that says what comes next: keep that.
      const hint = toolHint(app, tool);
      if (hint && tool !== Tool.Align && from !== Tool.Align && app.getValue(AppState, 'message') !== hint) say(app, hint);
      // A Room or View tool turned on from elsewhere shows its group (Add's picker stays closed: you are placing).
      const g = groupOf(tool);
      if (g && g !== 'add' && g !== this.group) this.setGroup(g);
      else if (!g && this.group === 'measure') this.setGroup(null);
      // Highlight the active tool button.
      for (const [t, btn] of this.toolBtns)
        btn?.setProperties({ variant: t === tool ? 'primary' : 'secondary' } as never);
      // The footer: the current tool's own controls, and Done to go back to selecting.
      this.doc?.getElementById('cutout-shape')?.setProperties({ display: tool === Tool.Cutout ? 'flex' : 'none' });
      const placing = tool !== Tool.None && tool !== Tool.Select && tool !== Tool.Workspace;
      const walls = tool === Tool.Walls || tool === Tool.RealWall;
      const doors = tool === Tool.Doors || tool === Tool.RealDoor;
      this.doc?.getElementById('wall-kind-controls')?.setProperties({ display: walls ? 'flex' : 'none' });
      this.doc?.getElementById('door-kind-controls')?.setProperties({ display: doors ? 'flex' : 'none' });
      this.doc?.getElementById('door-sizes')?.setProperties({ display: tool === Tool.Doors ? 'flex' : 'none' });
      this.doc?.getElementById('window-sizes')?.setProperties({ display: tool === Tool.Windows ? 'flex' : 'none' });
      this.doc
        ?.getElementById('wall-planned')
        ?.setProperties({ variant: tool === Tool.Walls ? 'primary' : 'secondary' } as never);
      this.doc
        ?.getElementById('door-planned')
        ?.setProperties({ variant: tool === Tool.Doors ? 'primary' : 'secondary' } as never);
      this.doc?.getElementById('tool-done')?.setProperties({ display: placing ? 'flex' : 'none' });
      this.doc?.getElementById<UIKit.Text>('tool-done-label')?.setProperties({ text: 'Done' });
      this.doc?.getElementById<UIKit.Text>('tool-title')?.setProperties({ text: toolName });
      // Lining the plan up is one job: put the rest of Setup away until it is done.
      const aligning = tool === Tool.Align || tool === Tool.Scan;
      if (aligning) this.world.getSystem(SpatialSurfaceSystem)?.dismiss();
      for (const id of ['import-room', 'tool-ceiling', 'start-over', 'start-over-title'])
        this.doc?.getElementById(id)?.setProperties({ display: aligning ? 'none' : 'flex' });
    }
    // Hide placement options while browsing another tray. Keep the tool
    // and any in-progress corner intact until the user picks a replacement.
    const showPlacement = tool !== Tool.None && tool !== Tool.Select && tool !== Tool.Workspace &&
      !(PLACE_TOOLS.has(tool) && this.group !== null);
    if (this.showPlacement !== showPlacement) {
      this.showPlacement = showPlacement;
      this.doc?.getElementById('tool-controls')?.setProperties({ display: showPlacement ? 'flex' : 'none' });
    }
    const showNewRun = tool === Tool.Walls && (app.getValue(AppState, 'chain') ?? 0) >= 2;
    if (this.showNewRun !== showNewRun) {
      this.showNewRun = showNewRun;
      this.doc?.getElementById('finish')?.setProperties({ display: showNewRun ? 'flex' : 'none' });
    }
    if (tool === Tool.Windows) {
      const size = windowSize(app.getValue(AppState, 'windowSize')).id;
      if (size !== this.lastWindow) {
        this.lastWindow = size;
        for (const { id } of WINDOW_SIZES)
          this.doc?.getElementById('window-' + id)?.setProperties({ variant: id === size ? 'primary' : 'secondary' } as never);
      }
    }
    if (tool === Tool.Doors) {
      const width = app.getValue(AppState, 'doorWidth');
      const isDoor = app.getValue(AppState, 'doorIsDoor');
      const preset = DOOR_SIZES.findIndex((s) => s.width === width && s.door === isDoor);
      if (preset !== this.lastDoorPreset) {
        this.lastDoorPreset = preset;
        for (const [i, id] of ['door-30', 'door-32', 'door-36', 'door-open'].entries()) {
          this.doc?.getElementById(id)?.setProperties({ variant: i === preset ? 'primary' : 'secondary' } as never);
        }
      }
    }
    // Reset reference corners only with Align, once some are saved.
    const hasPair = !!appContext().session.store.plan.reference;
    const action = !roomState.ready && !hasPair ? '' : tool === Tool.Align && cornerStep === 2
      ? 'Retry first corner' : hasPair ? 'Use saved corners' : 'Save corners';
    if (this.cornerAction !== action) {
      this.cornerAction = action;
      this.doc?.getElementById('align-corners')?.setProperties({ display: action ? 'flex' : 'none' });
      this.doc?.getElementById<UIKit.Text>('align-corners-label')?.setProperties({ text: action });
    }
    const canReset = roomState.ready && tool === Tool.Align && hasPair;
    if (canReset !== this.canResetAlign) {
      this.canResetAlign = canReset;
      this.doc?.getElementById('align-reset')?.setProperties({ display: canReset ? 'flex' : 'none' });
    }
    const display = app.getValue(AppState, 'display') ?? Display.Ghost;
    if (display !== this.lastDisplay) {
      this.lastDisplay = display;
      for (const [look] of DISPLAYS)
        this.doc?.getElementById('display-' + look)?.setProperties({ variant: look === display ? 'primary' : 'secondary' } as never);
    }
  }

  /**
   * Like the headset's own wrist menu: the dock opens when you raise your
   * left wrist into view and closes when you lower it, so it is never in the
   * way of the right ray. With the left input lost it stays open in front.
   */
  private wristInView(): boolean {
    this.player.head.getWorldPosition(this.head);
    this.player.gripSpaces.left.getWorldPosition(this.grip);
    if (this.grip.y <= TRACKED_MIN_Y) return true;
    this.player.head.getWorldQuaternion(this.headQuat);
    this.fwd.set(0, 0, -1).applyQuaternion(this.headQuat);
    this.toWrist
      .set(this.grip.x, this.grip.y + ABOVE_WRIST_M, this.grip.z)
      .sub(this.head)
      .normalize();
    const deg = (Math.acos(Math.min(1, Math.max(-1, this.fwd.dot(this.toWrist)))) * 180) / Math.PI;
    this.open = this.open ? deg < HIDE_DEG : deg < SHOW_DEG;
    return this.open;
  }

  private setChip(text: string): void {
    if (!text) {
      this.hints.hide(0);
      return;
    }
    this.player.gripSpaces.left.getWorldPosition(this.grip);
    if (this.grip.y <= TRACKED_MIN_Y) {
      this.hints.hide(0);
      return;
    }
    this.hintPos.copy(this.grip);
    this.hintPos.y -= 0.07;
    this.hints.show(0, text, this.hintPos, 0.022);
  }

  /**
   * Above the left wrist, facing the middle of the headset (not one eye),
   * a little below the eyes;
   * in front of you if the left input is lost. Small movements are eased so
   * the panel doesn't jitter with the hand, and it holds still while being
   * pressed (and a moment after), so a press lands where you aimed.
   */
  private place(obj: Object3D, delta: number): void {
    this.player.head.getWorldPosition(this.head);
    this.player.gripSpaces.left.getWorldPosition(this.grip);
    const now = performance.now();
    if (this.grip.y > TRACKED_MIN_Y) {
      this.target.set(this.grip.x, this.grip.y + 0.035, this.grip.z);
    } else {
      this.player.head.getWorldQuaternion(this.headQuat);
      this.fwd.set(-0.25, -0.35, -0.6).applyQuaternion(this.headQuat);
      this.target.copy(this.head).add(this.fwd);
    }
    const { x, y, z } = this.target;
    if (!this.placed) {
      this.dockAnchor.set(this.filterX.reset(x), this.filterY.reset(y), this.filterZ.reset(z));
    } else if (now < this.holdUntil) {
      this.filterX.hold(x);
      this.filterY.hold(y);
      this.filterZ.hold(z);
    } else {
      this.dockAnchor.set(this.filterX.update(x, delta), this.filterY.update(y, delta), this.filterZ.update(z, delta));
    }
    // Scale before computing the bottom pivot. Keep a pressed target still,
    // even if the user taps immediately after raising the wrist.
    if (!this.dockReveal.finished && now >= this.holdUntil) {
      const progress = this.dockReveal.step(delta, reducedMotion());
      obj.scale.copy(this.dockScale).multiplyScalar(.975 + .025 * progress);
    }
    // Centred on the headset left to right (no lean towards one eye); aimed a little below the eyes,
    // so a right hand resting low is in front of the panel and its ray can press it.
    obj.position.copy(this.dockAnchor);
    obj.lookAt(this.head.x, this.head.y - AIM_BELOW_EYES_M, this.head.z);
    const height = this.doc?.getElementById('menu-root')?.size.peek()?.[1] ?? 0;
    if (height) obj.translateY(height * 0.005 * obj.scale.y);
    // Aim from the panel's center, rather than leaving the expanded dock
    // pointing at the head from the bottom-edge pivot.
    obj.lookAt(this.head.x, this.head.y - AIM_BELOW_EYES_M, this.head.z);
    this.placed = true;
  }
}
