import {DiminishedViewSystem} from './plan/diminished-view.js';
import { stylePanels } from './ui/panel-theme.js';
import { drawMoreCharacters } from './ui/panel-font.js';
import { FloatingPanelMotionSystem } from './ui/spatial-panel.js';
import {
  DepthSensingSystem, IBLGradient, GroundShadowSystem,
  World,
  VisibilityState,
  InputSystem,
  PanelUISystem,
  SceneUnderstandingSystem,
  GrabSystem,
  TransformSystem,
  VisibilitySystem,
  XRLayerSystem,
  EnvironmentSystem,
  LevelSystem,
  CameraSystem,
  LightSystem,
  AudioSystem,
  EnvironmentRaycastSystem,
  ScreenSpaceUISystem,
  CanvasPointerSystem,
  RuntimeSettingsSystem,
  FollowSystem,
  GazeSystem,
  type Entity,
} from '@iwsdk/core';
import projectOptions from 'virtual:iwsdk-project';
import { createAppContext } from './app/context.js';
import { createPlanSession, requestPersistentStorage } from './app/planSession.js';
import { AppState } from './app-state-component.js';
import { DevStats } from './dev-stats-component.js';
import { DevStatsSystem, devOverlayRequested } from './dev-stats.js';
import { PerfProbeSystem } from './app/perf-probe.js';
import { PlanSpaceSystem } from './app/plan-space.js';
import { SettingsSystem } from './ui/settings-system.js';
import { InspectorSystem } from './inspector.js';
import { NativePanelLayersSystem } from './ui/native-panel-layers.js';
import { WorkspaceSystem } from './workspace.js';
import { SpatialSurfaceSystem } from './ui/spatial-surface-system.js';
import { MenuSystem } from './menu.js';
import { setupPageTools } from './page-tools.js';
import { setupCompanion } from './page/companion.js';
import { setupPlanPage } from './page/plan-page.js';
import { AlignmentSystem } from './plan/alignment-system.js';
import { PlanViewSystem } from './plan/plan-view.js';
import { RoomImportSystem } from './plan/room-import.js';
import { SpaceSetupSystem } from './plan/space-setup.js';
import { WallItemsViewSystem } from './plan/wall-items-view.js';
import { OpeningsViewSystem } from './plan/openings-view.js';
import { EditToolsSystem } from './tools/edit-tools.js';
import { RealToolsSystem } from './tools/real-tools.js';
import { RoomsToolSystem } from './tools/rooms-tool.js';
import { WallsToolSystem } from './tools/walls-tool.js';
import { WelcomePanelSystem } from './welcome-panel.js';
import { guardSystems } from './app/safe-systems.js';
import { lightenSystems } from './app/lighter-systems.js';
import { installProfiler } from './app/profiler-hooks.js';
import { CeilingViewSystem } from './plan/ceiling-view.js';
import { LabelScaleSystem } from './ui/label-scale.js';
import { CaptureSystem } from './capture/capture-system.js';
import { ScanSystem } from './capture/scan-system.js';
import { SplatSystem } from './capture/splat-system.js';
import { RevealSystem } from './capture/reveal-system.js';
import { InteractionRouterSystem } from './input/interaction-router.js';
import { feedback, FeedbackSystem } from './input/feedback.js';
import { ManipulationSystem } from './input/manipulation-system.js';
import { ToolHostSystem } from './tools/tool-host.js';
import { CutoutToolSystem } from './tools/cutout-tool.js';

import { installErrorLog, debugLog } from './app/debug-report.js';
import { dropBoundaryRequests, onARWake, sessionMode, xrOffFeatures } from './app/no-boundary.js';
import { say } from './app/say.js';
import { installXRSessionLog, logXRSession } from './app/xr-session-log.js';
import { FloorSpaceSystem } from './app/floor-space.js';
import { LightEstimationSystem } from './plan/light-estimation.js';

// Started here so the font has them before the first panel loads it.
drawMoreCharacters();
stylePanels();

/** Systems by name: class names are shortened in the build, so the debug report and ?sysoff= use these. */
const SYSTEM_NAMES = new Map<unknown, string>(
  Object.entries({
    FloorSpace: FloorSpaceSystem,
    InteractionRouter: InteractionRouterSystem,
    Manipulation: ManipulationSystem,
    Feedback: FeedbackSystem,
    WelcomePanel: WelcomePanelSystem,
    Alignment: AlignmentSystem,
    PlanSpace: PlanSpaceSystem,
    PlanView: PlanViewSystem,
    WallsTool: WallsToolSystem,
    EditTools: EditToolsSystem,
    RealTools: RealToolsSystem,
    RoomsTool: RoomsToolSystem,
    CutoutTool: CutoutToolSystem,
    ToolHost: ToolHostSystem,
    PerfProbe: PerfProbeSystem,
    SpaceSetup: SpaceSetupSystem,
    WallItemsView: WallItemsViewSystem,
    RoomImport: RoomImportSystem,
    Inspector: InspectorSystem,
    Settings: SettingsSystem,
    Menu: MenuSystem,
    DevStats: DevStatsSystem,
    DepthSensing: DepthSensingSystem,
    CeilingView: CeilingViewSystem,
    LabelScale: LabelScaleSystem,
    Capture: CaptureSystem,
    Scan: ScanSystem,
    Reveal: RevealSystem,
    Splat: SplatSystem,
    DiminishedView:DiminishedViewSystem,
    Input: InputSystem,
    Workspace: WorkspaceSystem,
    SpatialSurface: SpatialSurfaceSystem,
    PanelUI: PanelUISystem,
    SceneUnderstanding: SceneUnderstandingSystem,
    Grab: GrabSystem,
    Transform: TransformSystem,
    Visibility: VisibilitySystem,
    XRLayer: XRLayerSystem,
    Environment: EnvironmentSystem,
    Level: LevelSystem,
    Camera: CameraSystem,
    Light: LightSystem,
    LightEstimation: LightEstimationSystem,
    Audio: AudioSystem,
    EnvironmentRaycast: EnvironmentRaycastSystem,
    ScreenSpaceUI: ScreenSpaceUISystem,
    CanvasPointer: CanvasPointerSystem,
    RuntimeSettings: RuntimeSettingsSystem,
    Follow: FollowSystem,
    Gaze: GazeSystem,
    NativePanelLayers: NativePanelLayersSystem,
    FloatingPanelMotion: FloatingPanelMotionSystem,
    GroundShadow: GroundShadowSystem,
  }).map(([name, cls]) => [cls, name]),
);

installErrorLog();
// Before World.create, which offers the session: no boundary prompt on Quest.
dropBoundaryRequests();
installXRSessionLog();
const session = createPlanSession();
createAppContext(session);
void requestPersistentStorage();
setupPageTools(session);
setupPlanPage(session);
setupCompanion(session);
// Save immediately when the headset sleeps or the tab closes.
addEventListener('pagehide', () => session.flush());
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') session.flush();
});

World.create(document.getElementById('scene-container') as HTMLDivElement, projectOptions).then((world) => {
  // The authored root already specifies the gradient. Keep it on the active
  // level even if a freshly created level has no authored environment.
  const ensureLighting = (level: typeof world.activeLevel.value) => {
    if (level && !level.hasComponent(IBLGradient)) level.addComponent(IBLGradient, {
      sky: [0.96, 0.94, 0.9, 1], equator: [0.8, 0.76, 0.7, 1],
      ground: [0.46, 0.42, 0.38, 1], intensity: 0.45,
    });
  };
  ensureLighting(world.activeLevel.value);
  world.activeLevel.subscribe(ensureLighting);
  if (!world.getSystem(GroundShadowSystem)) world.registerSystem(GroundShadowSystem);
  debugLog.live.xrFeatures = 'not in XR';
  const companion = document.getElementById('companion');
  const enter = document.getElementById('enter-mr') as HTMLButtonElement | null;
  if (enter) {
    enter.hidden = !world.xrEnabled;
    enter.addEventListener('click', async () => {
      feedback.unlock();
      enter.disabled = true;
      try {
        await world.launchXR();
      } catch {
        const status = document.getElementById('page-status');
        if (status) status.textContent = 'Mixed reality could not start. Check headset permissions and try again.';
      } finally {
        enter.disabled = false;
      }
    });
  }
  const updateCompanion = (state: VisibilityState) => {
    const immersive = state !== VisibilityState.NonImmersive;
    document.body.toggleAttribute('data-immersive', immersive);
    // The browser companion is a separate surface from the immersive compositor.
    if (companion) companion.hidden = false;
  };
  updateCompanion(world.visibilityState.peek());
  world.visibilityState.subscribe(updateCompanion);
  // Diagnostics from the page address: ?xroff=feature,... (see no-boundary) and ?near=metres.
  const off = [...xrOffFeatures()];
  const near = Number(new URLSearchParams(location.search).get('near'));
  if (near > 0) {
    world.camera.near = near;
    world.camera.updateProjectionMatrix();
  }
  if (off.length || near > 0) debugLog.live.diagnostics = `xroff=${off.join(',') || '-'} near=${near > 0 ? near : 'default'}`;
  let app: Entity | undefined;
  const onXRSessionStart = () => {
    document.dispatchEvent(new Event('planner-xr-start'));
    const session = world.renderer.xr.getSession() as (XRSession & { enabledFeatures?: string[] }) | null;
    debugLog.live.xrFeatures = (session?.enabledFeatures ?? []).join(',') || 'unknown';
    console.info(`[xr] session features: ${debugLog.live.xrFeatures}`);
    if (session) {
      logXRSession(session, sessionMode(session));
      onARWake(session, sessionMode(session), () => say(app, 'Boundary showing again? Settings > Restart AR hides it.'));
    }
  };
  world.renderer.xr.addEventListener('sessionstart', onXRSessionStart);
  world.renderer.xr.addEventListener('sessionend', () => document.dispatchEvent(new Event('planner-xr-end')));
  // The native browser offer can be accepted while World.create is resolving.
  if (world.renderer.xr.getSession()) onXRSessionStart();
  // Diagnostics: ?sysoff=Name,Name skips those systems (names without "System", any case), to bisect a headset problem.
  const sysOff = new Set((new URLSearchParams(location.search).get('sysoff') ?? '').split(',').map((n) => n.trim().toLowerCase()).filter(Boolean));
  if (sysOff.size) {
    const register = world.registerSystem.bind(world);
    const skipped: string[] = [];
    (world as { registerSystem: unknown }).registerSystem = ((cls: { name: string }, opts?: unknown) => {
      const name = SYSTEM_NAMES.get(cls) ?? cls.name.replace(/System$/, '');
      if (sysOff.has(name.toLowerCase())) {
        skipped.push(name);
        debugLog.live.sysoff = skipped.join(',');
        return world;
      }
      return (register as (c: unknown, o?: unknown) => unknown)(cls, opts);
    }) as unknown;
  }
  world.createEntity().addComponent(DevStats, { enabled: devOverlayRequested() });
  app = world.createEntity().addComponent(AppState);
  // First, so every tool sees this frame's answer to "is the ray on a panel?".
  world.registerSystem(InteractionRouterSystem);
  world.registerSystem(FeedbackSystem);
  world.registerSystem(ManipulationSystem);
  world.registerSystem(FloorSpaceSystem);
  world.registerSystem(WelcomePanelSystem);
  world.registerSystem(AlignmentSystem);
  // Right after the room pose is updated, so everything this frame sees the same plan placement.
  world.registerSystem(PlanSpaceSystem);
  world.registerSystem(PlanViewSystem);
  world.registerSystem(WallsToolSystem);
  world.registerSystem(EditToolsSystem);
  world.registerSystem(RealToolsSystem);
  world.registerSystem(RoomsToolSystem);
  world.registerSystem(CutoutToolSystem);
  world.registerSystem(PerfProbeSystem);
  world.registerSystem(SpaceSetupSystem);
  world.registerSystem(WallItemsViewSystem);
  world.registerSystem(OpeningsViewSystem);
  world.registerSystem(RoomImportSystem);
  world.registerSystem(InspectorSystem);
  world.registerSystem(MenuSystem);
  world.registerSystem(WorkspaceSystem);
  world.registerSystem(SpatialSurfaceSystem);
  if (!world.getSystem(XRLayerSystem)) world.registerSystem(XRLayerSystem, { priority: 1 });
  if (!world.getSystem(AudioSystem)) world.registerSystem(AudioSystem);
  // Active pointer handling runs once, after the passive views and workspace UI sync.
  world.registerSystem(ToolHostSystem);
  world.registerSystem(DevStatsSystem);
  // Depth: real things in front of a see-through cut hide it (DepthOccludable), and the painted-joists preview.
  world.registerSystem(DepthSensingSystem, {
    configData: { enableDepthTexture: true, enableOcclusion: true, useFloat32: true, blurRadius: 12 },
  });
  // three adds its own full-screen depth plane to every render while depth sensing is on: a hard occluder for
  // everything, drawn for both eyes each frame. DepthOccludable alone decides what real things hide.
  world.renderer.xr.getDepthSensingMesh = () => null;
  world.registerSystem(SettingsSystem);
  world.registerSystem(LightEstimationSystem);
  world.registerSystem(CeilingViewSystem);
  world.registerSystem(LabelScaleSystem);
  world.registerSystem(CaptureSystem);
  world.registerSystem(ScanSystem);
  // All floating panels have settled their visibility before motion and quad sync.
  world.registerSystem(FloatingPanelMotionSystem);
  world.registerSystem(NativePanelLayersSystem);
  // RevealSystem decides this frame's see-through (masks, clips, splat mode) before SplatSystem sets the draw state.
  world.registerSystem(DiminishedViewSystem);
  world.registerSystem(RevealSystem);
  world.registerSystem(SplatSystem);
  lightenSystems(world);
  guardSystems(world, SYSTEM_NAMES);
  installProfiler(world);
});
