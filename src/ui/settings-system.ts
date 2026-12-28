import { FIRST_STEP } from '../core/first-steps.js';
import { PALETTE } from './palette.js';
import { sharpTextLayersEnabled, setSharpTextLayers } from '../app/panel-layer-preference.js';
import { createSystem, DepthSensingSystem, type UIKit, type UIKitMLAsset, type Entity } from '@iwsdk/core';
import { AppState } from '../app-state-component.js';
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
import { setPanelActive } from './panel-active.js';
import { placePanelInFront } from './spatial-panel.js';
import { captureService } from '../capture/capture-service.js';
import { perfTest } from '../app/perf-test.js';
import { restartXR } from '../app/restart-xr.js';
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
      if (!this.depth) return this.say('This headset cannot do that.');
      const enabled = !this.depth.config.enableOcclusion.peek();
      this.depth.config.enableOcclusion.value = enabled;
      this.say(enabled ? 'Real things now cover the plan behind them.' : 'The plan now shows through real things.');
      try {
        localStorage.setItem(DEPTH_KEY, String(enabled));
      } catch {}
    });
    on('settings-sharp-text', () => {
      const enabled = !sharpTextLayersEnabled();
      setSharpTextLayers(enabled);
      this.say(enabled ? 'Sharper text is on where the headset supports it.' : 'Standard text.');
    });
    on('settings-brightness-less', () => this.adjustBrightness(-SCENE_BRIGHTNESS_STEP));
    on('settings-brightness-more', () => this.adjustBrightness(SCENE_BRIGHTNESS_STEP));
    for (const value of SCAN_RESOLUTIONS)
      on('settings-scan-' + Math.round(value * 100), () => {
        if (scanResolutionFromAddress) return this.say('Scan resolution is set by ?splat=lowres in the address.');
        setScanResolution(value);
        this.say(
          value < 1
            ? `Photo scan at ${Math.round(value * 100)}% detail, 90 Hz.`
            : 'Photo scan at full detail, 72 Hz.',
        );
      });
    on('settings-perf-test', (app) => {
      if (perfTest.running) return this.say('The speed test is already running.');
      perfTest.start(app);
      this.say('Close Settings, look at the cut with your hands down, and hold still for about 35 s.');
    });
    on('settings-first-steps', (app) => {
      app.setValue(AppState, 'firstSteps', FIRST_STEP.menu);
      app.setValue(AppState, 'settingsOpen', false);
    });
    on('settings-restart-ar', () => {
      this.say('Restarting AR...');
      void restartXR(this.world);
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
      if (this.panel?.object3D) placePanelInFront(this.panel.object3D, this.player.head, PLACEMENT);
      this.refresh();
    } else {
      app.setValue(AppState, 'settingsOpen', false);
      this.stopVoice();
    }
  }
  private adjustBrightness(delta: number): void {
    const saved = saveSceneBrightness(sceneBrightness() + delta);
    this.say(saved ? 'Brightness saved.' : 'Brightness changed, but storage is unavailable.', !saved);
  }
  private stopVoice(): void {
    this.playback.stop();
  }
  private say(text: string, error = false): void {
    this.doc
      ?.getElementById<UIKit.Text>('settings-status')
      ?.setProperties({ text, color: error ? PALETTE.danger : PALETTE.muted });
  }
  private refresh(): void {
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
        backgroundColor: value ? PALETTE.accent : PALETTE.pressed,
        justifyContent: value ? 'flex-end' : 'flex-start',
      });
      this.doc?.getElementById<UIKit.Text>('settings-' + id + '-label')?.setProperties({ text: label });
    };
    toggle('voice', 'Read replies aloud', prefs.voiceReplies);
    toggle('camera', 'Camera photos', prefs.camera);
    toggle('sounds', 'Sounds', feedback.soundEffects);
    toggle('haptics', 'Vibration', feedback.haptics);
    toggle('depth', 'Real things in front', this.depth?.config.enableOcclusion.peek() ?? false);
    toggle('sharp-text', 'Sharper text', sharpTextLayersEnabled());
    const brightness = sceneBrightness();
    this.doc
      ?.getElementById<UIKit.Text>('settings-brightness-label')
      ?.setProperties({ text: Math.round(brightness * 100) + '%' });
    this.doc?.getElementById('settings-brightness-less')?.setProperties({ disabled: brightness <= 0.5 });
    this.doc?.getElementById('settings-brightness-more')?.setProperties({ disabled: brightness >= 1.5 });
    this.doc?.getElementById('settings-scan')?.setProperties({ display: captureService.current ? 'flex' : 'none' });
    const resolution = scanResolution();
    for (const value of SCAN_RESOLUTIONS)
      this.doc?.getElementById('settings-scan-' + Math.round(value * 100))?.setProperties({
        variant: value === resolution ? 'primary' : 'secondary',
        disabled: scanResolutionFromAddress,
      });
  }
}
