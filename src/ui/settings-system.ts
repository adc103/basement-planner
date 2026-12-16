import { sharpTextLayersEnabled, setSharpTextLayers } from '../app/panel-layer-preference.js';
import { createSystem, DepthSensingSystem, type UIKit, type UIKitMLAsset, type Entity } from '@iwsdk/core';
import { AppState, Selection } from '../app-state-component.js';
import { AI_CONFIG_KEY, loadAIConfig, saveAIConfig, MODEL_PRESETS, type AIConfig } from '../ai/config.js';
import { VoicePlayback } from '../ai/voice.js';
import {
  workspacePreferences,
  saveWorkspacePreferences,
  sceneBrightness,
  saveSceneBrightness,
  SCENE_BRIGHTNESS_STEP,
} from '../app/workspace-preferences.js';
import { feedback } from '../input/feedback.js';
import { appContext } from '../app/context.js';
import { editTarget } from '../app/edit-target.js';
import { FINISHES } from '../core/plan.js';
import { setWholeFloorFinish } from '../core/flooring.js';
import { saveShowPrefs } from '../app/show-layers.js';
import { setPanelActive } from './panel-active.js';
import { placePanelInFront } from './spatial-panel.js';
import { captureService } from '../capture/capture-service.js';
import { perfTest } from '../app/perf-test.js';
import { renewUnbounded } from '../app/floor-space.js';
import {
  SCAN_RESOLUTIONS,
  scanResolution,
  scanResolutionFromAddress,
  setScanResolution,
} from '../capture/splat-settings.js';

const PLACEMENT = { distance: 0.72, elevation: 0.01 };
const DEPTH_KEY = 'bp:depth-occlusion';
export function formatModelSlug(model: string): string {
  const name = model.slice(model.lastIndexOf('/') + 1);
  return (
    name
      .split(/[-_\s]+/)
      .filter(Boolean)
      .map((word) => {
        if (/^(gpt|ai|tts|stt|llm|xl|vl)$/i.test(word)) return word.toUpperCase();
        return word.charAt(0).toUpperCase() + word.slice(1);
      })
      .join(' ') || model
  );
}
/** Keep the last custom model for this provider available after cycling presets. */
export function nextSettingsModel(config: AIConfig, storage: Pick<Storage, 'getItem' | 'setItem'>): string | undefined {
  const presets = MODEL_PRESETS[config.provider].map((preset) => preset.id);
  if (!presets.length) return undefined;
  const key = AI_CONFIG_KEY + ':headset-model:' + config.provider;
  if (!presets.includes(config.model)) storage.setItem(key, config.model);
  const saved = storage.getItem(key);
  if (saved && !presets.includes(saved)) presets.push(saved);
  return presets[(presets.indexOf(config.model) + 1) % presets.length];
}

export class SettingsSystem extends createSystem({ app: { required: [AppState] } }) {
  private panel?: Entity;
  private doc?: UIKitMLAsset;
  private shown = false;
  private layoutChoice = '';
  private playback = new VoicePlayback(undefined, (status) => {
    if (this.shown) this.say(status.message, status.route === 'error');
  });
  private depth?: DepthSensingSystem;
  init(): void {
    this.panel = this.world.getSceneEntity('settings');
    this.doc = this.world.getSceneObject<UIKitMLAsset>('settings');
    this.depth = this.world.getSystem(DepthSensingSystem);
    try {
      if (this.depth && localStorage.getItem(DEPTH_KEY) !== null)
        this.depth.config.enableOcclusion.value = localStorage.getItem(DEPTH_KEY) !== 'false';
    } catch {}
    setPanelActive(this.panel, false);
    const on = (id: string, fn: (app: Entity) => void) => {
      const el = this.doc?.getElementById(id);
      if (!el) return;
      el.name = id;
      const click = () => {
        feedback.unlock();
        const app = this.queries.app.entities.values().next().value;
        if (app) {
          fn(app);
          this.refresh();
        }
      };
      el.addEventListener('click', click);
      this.cleanupFuncs.push(() => el.removeEventListener('click', click));
    };
    on('settings-done', (app) => app.setValue(AppState, 'settingsOpen', false));
    on('settings-model', () => {
      try {
        const config = loadAIConfig();
        const model = nextSettingsModel(config, localStorage);
        if (!model) return this.say('Choose a live provider in Companion > AI Setup first.');
        saveAIConfig({ ...config, model });
        this.say('Model saved.');
      } catch {
        this.say('Could not save model.', true);
      }
    });
    on('settings-layout', () => {
      const { active, list } = appContext().session.readLayoutVariants();
      const choices = list.filter((item) => item.id === active || item.plan);
      const at = choices.findIndex((item) => item.id === (this.layoutChoice || active));
      this.layoutChoice = choices[(at + 1) % choices.length]?.id ?? active;
    });
    on('settings-layout-open', (app) => {
      if (!this.layoutChoice) return;
      try {
        const name = appContext().session.openLayoutVariant(this.layoutChoice);
        app.setValue(AppState, 'selectedKind', Selection.None);
        app.setValue(AppState, 'selectedId', '');
        this.say(`Opened ${name}.`);
      } catch (error) {
        this.say(error instanceof Error ? error.message : 'Could not open this layout.', true);
      }
    });
    on('settings-voice', () => {
      const value = !workspacePreferences().voiceReplies;
      saveWorkspacePreferences({ voiceReplies: value });
      if (!value) this.stopVoice();
    });
    on('settings-camera', () => saveWorkspacePreferences({ camera: !workspacePreferences().camera }));
    on('settings-test-voice', () => {
      this.playback.unlock();
      this.say('Testing voice...');
      void this.playback.play(loadAIConfig(), 'Hello. Your basement planner voice is ready.');
    });
    on('settings-sounds', () => {
      feedback.setSoundEffects(!feedback.soundEffects);
      if (feedback.soundEffects) feedback.unlock();
    });
    on('settings-haptics', () => {
      feedback.setHaptics(!feedback.haptics);
      if (feedback.haptics) feedback.emit('commit');
    });
    on('settings-depth', () => {
      if (!this.depth) return this.say('Depth occlusion is unavailable on this headset.');
      const enabled = !this.depth.config.enableOcclusion.peek();
      this.depth.config.enableOcclusion.value = enabled;
      try {
        localStorage.setItem(DEPTH_KEY, String(enabled));
      } catch {}
    });
    on('settings-sharp-text', () => {
      const enabled = !sharpTextLayersEnabled();
      setSharpTextLayers(enabled);
      this.say(enabled ? 'Sharp text layers enabled where supported.' : 'Standard text rendering restored.');
    });
    on('settings-brightness-less', () => this.adjustBrightness(-SCENE_BRIGHTNESS_STEP));
    on('settings-brightness-more', () => this.adjustBrightness(SCENE_BRIGHTNESS_STEP));
    for (const finish of FINISHES)
      on('settings-floor-' + finish, (app) => {
        editTarget().edit('Whole-floor finish', (d) => setWholeFloorFinish(d, finish));
        app.setValue(AppState, 'showFloorFinishes', finish !== 'none');
        saveShowPrefs(app);
        feedback.emit('commit');
        this.say('Floor finish saved. Undo restores the previous finish.');
      });
    for (const value of SCAN_RESOLUTIONS)
      on('settings-scan-' + Math.round(value * 100), () => {
        if (scanResolutionFromAddress) return this.say('Scan resolution is set by ?splat=lowres in the address.');
        setScanResolution(value);
        this.say(
          value < 1
            ? `Scan drawn at ${Math.round(value * 100)}% in cuts, 90 Hz.`
            : 'Scan drawn at full resolution in cuts, 72 Hz.',
        );
      });
    on('settings-perf-test', (app) => {
      if (perfTest.running) return this.say('The performance test is already running.');
      perfTest.start(app);
      this.say('Close Settings, look at the cut with your hands down, and hold still for about 35 s.');
    });
    on('settings-boundary', () => {
      this.say('Switching to a new unbounded space...');
      renewUnbounded().then(
        (ok) => this.say(ok ? 'New unbounded space in use. Is the boundary gone?' : 'This session has no unbounded space.'),
        () => this.say('Quest refused a new unbounded space.'),
      );
    });
    this.cleanupFuncs.push(() => {
      this.playback.dispose();
      setPanelActive(this.panel, false);
    });
  }
  update(): void {
    const app = this.queries.app.entities.values().next().value;
    if (!app) return;
    const show = !!app.getValue(AppState, 'settingsOpen') && this.world.renderer.xr.getSession() !== null;
    if (show === this.shown) return;
    this.shown = show;
    setPanelActive(this.panel, show);
    if (show) {
      this.layoutChoice = '';
      if (this.panel?.object3D) placePanelInFront(this.panel.object3D, this.player.head, PLACEMENT);
      this.refresh();
    } else {
      app.setValue(AppState, 'settingsOpen', false);
      this.stopVoice();
    }
  }
  private adjustBrightness(delta: number): void {
    const saved = saveSceneBrightness(sceneBrightness() + delta);
    this.say(saved ? 'Scene brightness saved.' : 'Brightness changed, but storage is unavailable.', !saved);
  }
  private stopVoice(): void {
    this.playback.stop();
  }
  private say(text: string, error = false): void {
    this.doc
      ?.getElementById<UIKit.Text>('settings-status')
      ?.setProperties({ text, color: error ? '#f87171' : '#b8bbc0' });
  }
  private refresh(): void {
    const variants = appContext().session.readLayoutVariants();
    const choice = variants.list.find((item) => item.id === (this.layoutChoice || variants.active));
    this.doc
      ?.getElementById('settings-layout-row')
      ?.setProperties({ display: variants.list.length > 1 ? 'flex' : 'none' });
    this.doc
      ?.getElementById<UIKit.Text>('settings-layout-label')
      ?.setProperties({ text: 'Layout: ' + (choice?.name ?? 'Current') });
    this.doc
      ?.getElementById('settings-layout-open')
      ?.setProperties({ disabled: !choice?.plan || choice.id === variants.active });
    const config = loadAIConfig(),
      prefs = workspacePreferences();
    this.doc?.getElementById<UIKit.Text>('settings-model-label')?.setProperties({
      text:
        'Model: ' +
        (config.provider === 'demo'
          ? 'Local demo'
          : (MODEL_PRESETS[config.provider].find((p) => p.id === config.model)?.label ??
            formatModelSlug(config.model))),
    });
    const toggle = (id: string, label: string, value: boolean) => {
      this.doc?.getElementById('settings-' + id)?.setProperties({ variant: 'secondary' });
      this.doc?.getElementById('settings-' + id + '-track')?.setProperties({
        backgroundColor: value ? '#288c70' : '#62656a',
        justifyContent: value ? 'flex-end' : 'flex-start',
      });
      this.doc?.getElementById<UIKit.Text>('settings-' + id + '-label')?.setProperties({ text: label });
    };
    toggle('voice', 'Voice replies', prefs.voiceReplies);
    toggle('camera', 'Camera', prefs.camera);
    toggle('sounds', 'Sounds', feedback.soundEffects);
    toggle('haptics', 'Haptics', feedback.haptics);
    toggle('depth', 'Depth occlusion', this.depth?.config.enableOcclusion.peek() ?? false);
    toggle('sharp-text', 'Sharp text layers', sharpTextLayersEnabled());
    const brightness = sceneBrightness();
    this.doc
      ?.getElementById<UIKit.Text>('settings-brightness-label')
      ?.setProperties({ text: 'Scene brightness: ' + Math.round(brightness * 100) + '%' });
    this.doc?.getElementById('settings-brightness-less')?.setProperties({ disabled: brightness <= 0.5 });
    this.doc?.getElementById('settings-brightness-more')?.setProperties({ disabled: brightness >= 1.5 });
    this.doc?.getElementById('settings-scan')?.setProperties({ display: captureService.current ? 'flex' : 'none' });
    const resolution = scanResolution();
    for (const value of SCAN_RESOLUTIONS)
      this.doc?.getElementById('settings-scan-' + Math.round(value * 100))?.setProperties({
        variant: value === resolution ? 'primary' : 'secondary',
        disabled: scanResolutionFromAddress,
      });
    const finish = editTarget().plan.settings.defaultFloorFinish;
    for (const value of FINISHES)
      this.doc
        ?.getElementById('settings-floor-' + value)
        ?.setProperties({ variant: value === finish ? 'primary' : 'secondary' });
  }
}
