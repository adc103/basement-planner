import { createComponent, Types } from '@iwsdk/core';

export const Tool = {
  None: 'none',
  Walls: 'walls',
  Doors: 'doors',
  Windows: 'windows',
  Select: 'select',
  Delete: 'delete',
  Align: 'align',
  RealWall: 'realwall',
  RealDoor: 'realdoor',
  Measure: 'measure',
  Size: 'size',
  Rooms: 'rooms',
  Ceiling: 'ceiling',
  Scan: 'scan',
  Cutout: 'cutout',
  Workspace: 'workspace',
  Walkthrough: 'walkthrough',
  /** Puts down the chosen object preset (see Placing in app/active-tool.ts). */
  Place: 'place',
  HideArea: 'hide-area',
} as const;
export type ToolId = (typeof Tool)[keyof typeof Tool];

export const Display = { Ghost: 'ghost', Cutaway: 'cutaway', Solid: 'solid' } as const;

export const Selection = { None: 'none', Wall: 'wall', Door: 'door', Room: 'room', Floor: 'floor', Cutout: 'cutout', Fixture: 'fixture', HiddenRegion:'hidden-region', Measure: 'measure' } as const;

/**
 * App UI state on one entity, so the CLI can read it (`ecs query`) and jump it
 * (`ecs set-component ... tool walls`).
 */
export const AppState = createComponent('AppState', {
  tool: { type: Types.Enum, default: Tool.None, enum: Tool },
  activeToolMode: { type: Types.String, default: 'inactive' },
  dimensionHudCount: { type: Types.Int32, default: 0 },
  roomPointerActive: { type: Types.Boolean, default: false },
  hoveredPanel: { type: Types.String, default: '' },
  interactionPriority: { type: Types.String, default: 'room-tool' },
  settingsOpen: {type:Types.Boolean,default:false},
  workspaceVoiceCommand: { type: Types.String, default: '' },
  workspaceAIProgress: { type: Types.String, default: '' },
  workspaceVoiceState: { type: Types.String, default: '' },
  workspaceOpen: { type: Types.Boolean, default: false },
  workspaceCamera: { type: Types.Boolean, default: false },
  workspacePhotoCount: { type: Types.Int32, default: 0 },
  workspaceMarking: { type: Types.Boolean, default: false },
  workspaceClearMarks: { type: Types.Boolean, default: false },
  workspaceMarkCount: { type: Types.Int32, default: 0 },
  /** Standalone walkthrough only. Empty for layout and AI comparisons. */
  tourView: { type: Types.String, default: '' },
  display: { type: Types.Enum, default: Display.Ghost, enum: Display },
  /** Walls in the plan (kept in sync by the plan view). */
  walls: { type: Types.Int32, default: 0 },
  /** Corners placed in the wall chain being drawn (0 = not drawing). */
  chain: { type: Types.Int32, default: 0 },
  /** Same label as the live wall preview, including the snap cue. */
  wallHint: { type: Types.String, default: '' },
  /** Clear span between wall faces, in inches. */
  liveLengthIn: { type: Types.Float32, default: 0 },
  canUndo: { type: Types.Boolean, default: false },
  canRedo: { type: Types.Boolean, default: false },
  /** Width for new doors, inches (the menu cycles 30, 32, 36, 36 opening). */
  doorWidth: { type: Types.Float32, default: 32 },
  /** New openings are doors (true) or plain wide openings (false). */
  doorIsDoor: { type: Types.Boolean, default: true },
  /** Size for new windows (WINDOW_SIZES in core/openings.ts). */
  windowSize: { type: Types.String, default: 'medium' },
  /** The item the object picker will replace, or empty when it places a new one. */
  swapFixture: { type: Types.String, default: '' },
  /** What the Select tool has picked; `selectedId` is its plan id. */
  selectedKind: { type: Types.Enum, default: Selection.None, enum: Selection },
  selectedId: { type: Types.String, default: '' },
  /** Temporary floor sample. Never part of plan edits or AI review. */
  floorPreviewRoom: { type: Types.String, default: '' },
  floorPreviewFinish: { type: Types.String, default: '' },
  /** Pin type the Pins tool places (a MARKER_TYPES value). */
  objectPreset: { type: Types.String, default: 'outlet' },
  /** Set by the menu's Import room button; the room import consumes it. */
  importRequested: { type: Types.Boolean, default: false },
  /** Where the selection is, for tests: wall "ax,ay,bx,by" or door "wallId@offset" (inches). */
  selectedYaw: { type: Types.Float32, default: 0 },
  selectionInfo: { type: Types.String, default: '' },
  /** Test hook: load the busy demo basement. Consumed by the plan view. */
  demoRequested: { type: Types.Boolean, default: false },
  /** Test hook: load real walls matching the synthetic capture's room. */
  fixtureWallsRequested: { type: Types.Boolean, default: false },
  /** Test hook: clear the plan (as a fresh visit). Consumed by the plan view. */
  resetRequested: { type: Types.Boolean, default: false },
  /** Set by the menu's Finish button; the active tool consumes it. */
  finishRequested: { type: Types.Boolean, default: false },
  /** Measured joist underside, inches (0 = not measured); mirrors the plan for tests. */
  joistHeightIn: { type: Types.Float32, default: 0 },
  /** Soffits in the plan (kept in sync by the ceiling view). */
  soffits: { type: Types.Int32, default: 0 },
  /** A capture (Hyperscape export) is imported; `captureInfo` summarizes it. */
  captureLoaded: { type: Types.Boolean, default: false },
  captureInfo: { type: Types.String, default: '' },
  /** Show the aligned scan in the room. */
  scanShown: { type: Types.Boolean, default: false },
  /** View > Show layers (see app/show-layers.ts); remembered on this device. */
  showPictures: { type: Types.Boolean, default: true },
  showFixtures: { type: Types.Boolean, default: true },
  showRealWalls: { type: Types.Boolean, default: true },
  showPlanWalls: { type: Types.Boolean, default: true },
  showCeilings: { type: Types.Boolean, default: true },
  showHiddenRegions:{type:Types.Boolean,default:true},
  showFloorFinishes: { type: Types.Boolean, default: false },
  showMeasures: { type: Types.Boolean, default: true },
  showRoomNames: { type: Types.Boolean, default: true },
  /** What each Show layer draws now, e.g. 'pictures:1 realWalls:12 ...' (for tests). */
  layersDrawn: { type: Types.String, default: '' },
  /** Walls Space Setup has for this room (0 = none or not known yet). */
  spaceSetupWalls: { type: Types.Int16, default: 0 },
  /** Start over: empty plan, no scan (set by the menu or a test). */
  startOverRequested: { type: Types.Boolean, default: false },
  /** Read-only: whether the scan is drawn right now (for tests). */
  scanDrawn: { type: Types.Boolean, default: false },
  /** Scan pose for tests: "yawDeg,x,y" (plan meters), empty until placed. */
  scanPose: { type: Types.String, default: '' },
  /** Live wall points gathered while aligning (for tests and the panel). */
  scanSamples: { type: Types.Int32, default: 0 },
  /** Test hook: place the scan directly, "yawDeg,x,y" (plan meters). */
  scanPoseRequested: { type: Types.String, default: '' },
  /** Cut-out tool shape: rect (two corners) or free (any shape, corner by corner). */
  cutoutShape: { type: Types.String, default: 'rect' },
  /** Test hook: ignore Space Setup in the real-wall tools (to test the scan path in the emulator). */
  spaceSetupIgnored: { type: Types.Boolean, default: false },
  /** Test hook: set true to get the Space Setup walls (plan meters, JSON [[x0,y0,x1,y1],...]) in roomWalls. */
  roomWallsRequested: { type: Types.Boolean, default: false },
  roomWalls: { type: Types.String, default: '' },
  /** See-through cut-outs currently drawn (removed walls, cut openings). */
  revealCount: { type: Types.Int32, default: 0 },
  /** How the loaded splat is drawn: rayquad (Hyperscape's own SPZ) or gaussian (standard SPZ). */
  splatKernel: { type: Types.String, default: '' },
  /** Splat loading state for tests and the panel: none, loading, ready, failed. */
  splatState: { type: Types.String, default: 'none' },
  /** Test hook: forget every saved cut-out pruning (cold-cache runs). */
  pruneCacheClearRequested: { type: Types.Boolean, default: false },
  /** Test hook: import the synthetic capture at test/capture-fixture.zip. */
  captureFixtureRequested: { type: Types.Boolean, default: false },
  /** File under public/test/ the fixture hook imports. */
  captureFixtureFile: { type: Types.String, default: 'capture-fixture.zip' },
  /** Test hook: remove the imported capture. */
  captureClearRequested: { type: Types.Boolean, default: false },
  /**
   * Space Setup start flow: off, looking (first seconds in AR), found (room
   * planes ready to use), none (nothing saved), scanning (Quest's room scan
   * is open), failed (the scan didn't run), done (used or skipped).
   */
  roomSetup: { type: Types.String, default: 'off' },
  /** First-time guide (core/first-steps.ts): 0 off, 1 menu, 2 wall, 3 move, 4 all set. Set 1 to show it. */
  firstSteps: { type: Types.Int8, default: 0 },
  /** Read-only: the wrist menu is up. */
  menuShown: { type: Types.Boolean, default: false },
  /** What Space Setup has, for the start card ("4 walls, 1 door, 2 pictures"). */
  roomSetupInfo: { type: Types.String, default: '' },
  /** Quest can open its room scan from here this session (initiateRoomCapture, unused). */
  roomScanAvailable: { type: Types.Boolean, default: false },
  /** Set by the start card's Scan room button. */
  roomScanRequested: { type: Types.Boolean, default: false },
  /** Test hook: behave as if Space Setup had no room (planes come back after an emulated scan). */
  spaceSetupHidden: { type: Types.Boolean, default: false },
  /** Test hook: pretend the session can open Quest's room scan (the emulator can't). */
  roomCaptureEmulated: { type: Types.Boolean, default: false },
  /** Test hook: extra wall-art boxes as if they arrived later as meshes, JSON [{label, corners: [[x,y,z],...]}] in world meters. */
  wallArtTest: { type: Types.String, default: '' },
  /** Pictures on walls, "wallId:u0-u1" joined by |, for tests. */
  wallItemsInfo: { type: Types.String, default: '' },
  /** Wall art Space Setup recognised (pictures hung on real walls), for tests. */
  wallItems: { type: Types.Int16, default: 0 },
  /**
   * Lining the scan up with the room: none, searching (the whole-room search
   * is running), proposed (a fit is shown, waiting for Use this fit), nofit,
   * confirmed (kept, and restored next time).
   */
  scanFit: { type: Types.String, default: 'none' },
  /** The placement being considered (degrees, x, y meters), not accepted: empty when none. */
  scanCandidate: { type: Types.String, default: '' },
  /** Placements that fit about as well (Other fit steps through them). */
  scanFits: { type: Types.Int8, default: 0 },
  /** Pins, "x,y,z@wallId" (or @floor) joined by |, plan inches: for tests. */
  pinsInfo: { type: Types.String, default: '' },
  /** See-through decisions that landed after the splat's draw state was set that frame (should stay 0). */
  splatLateModes: { type: Types.Int16, default: 0 },
  /** The plan's place in the room (RoomLock): off, waiting-floor, restoring, placed, lost, unanchored. */
  roomLock: { type: Types.String, default: 'off' },
  /** Why it is lost, when it is. */
  roomLockReason: { type: Types.String, default: '' },
  /** Distance (cm) of two plan landmarks from Space Setup's nearest corners, logged once the plan is placed: "a,b". */
  roomLandmarks: { type: Types.String, default: '' },
  /** Test hook: shift the plan's place in the room ("dx,dz,deg"), as a stale session would. */
  planShiftTest: { type: Types.String, default: '' },
  /** Test hook: replace the saved room-position handle with one that can't be restored. */
  anchorHandleBreak: { type: Types.Boolean, default: false },
  /** Test hook: the next restored anchor comes back this far off ("dx,dz,deg"), as a Quest's sometimes does. */
  anchorDriftTest: { type: Types.String, default: '' },
  /** Set by Realign to room: fit the plan as a whole onto Space Setup's walls. */
  realignRequested: { type: Types.Boolean, default: false },
  /** Start the two-point guide without a room fit, or restart its first point. */
  cornerAlignRequested: { type: Types.Boolean, default: false },
  cornerStep: { type: Types.Int8, default: 0 },
  /** Last hint shown to the user. */
  message: { type: Types.String, default: '' },
});

/** Transient presentation overrides must never leak into the editor. */
export function tourView(app: import('@iwsdk/core').Entity): string {
  return app.getValue(AppState, 'tool') === Tool.Walkthrough ? app.getValue(AppState, 'tourView') ?? '' : '';
}
