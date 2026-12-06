import { worstSystem } from './app/safe-systems.js';
import { createSystem, UIKit, UIKitMLAsset } from '@iwsdk/core';
import { DevStats } from './dev-stats-component.js';
import { debugLog } from './app/debug-report.js';

/** Set from the flat page's Frame rate button; the system applies it next frame. */
export const devToggle = { requested: null as boolean | null };

const SAMPLE_SECONDS = 0.5;

/**
 * Diagnostics: parts of the overlay to leave out, from the page's `?devparts=`
 * (comma separated: page, panel, chip), to find which one makes the headset blink.
 */
export const devPartsOff: Set<string> = (() => {
  try {
    return new Set((new URLSearchParams(location.search).get('devparts') ?? '').split(',').map((p) => p.trim()).filter(Boolean));
  } catch {
    return new Set<string>();
  }
})();

/** Dev overlay is on with `?dev` in the URL, or after `localStorage['bp:dev'] = '1'`. */
export function devOverlayRequested(): boolean {
  try {
    return new URLSearchParams(location.search).has('dev') || localStorage.getItem('bp:dev') === '1';
  } catch {
    return false;
  }
}

/**
 * Samples frame time and renderer counters twice a second and shows them on the
 * flat page and in the welcome panel. No allocations per frame.
 */
export class DevStatsSystem extends createSystem({
  stats: { required: [DevStats] },
}) {
  private elapsed = 0;
  private frames = 0;
  private worst = 0;
  private shown = false;
  private domLine: HTMLElement | null = null;
  private panelLine: UIKit.Text | null | undefined;

  init(): void {
    this.domLine = document.getElementById('dev-overlay');
    const panel = this.world.getSceneObject<UIKitMLAsset>('welcome-panel');
    this.panelLine = panel?.getElementById<UIKit.Text>('dev-stats');
  }

  update(delta: number): void {
    const entity = this.queries.stats.entities.values().next().value;
    if (entity == null) return;
    entity.setValue(DevStats, 'frame', ((entity.getValue(DevStats, 'frame') ?? 0) + 1) | 0);
    if (worstSystem.ms > (entity.getValue(DevStats, 'worstSystemMs') ?? 0)) {
      entity.setValue(DevStats, 'worstSystemMs', worstSystem.ms);
      entity.setValue(DevStats, 'worstSystem', worstSystem.name);
    }
    worstSystem.ms = 0;
    if (devToggle.requested !== null) {
      entity.setValue(DevStats, 'enabled', devToggle.requested);
      devToggle.requested = null;
    }
    const enabled = entity.getValue(DevStats, 'enabled') ?? false;
    debugLog.live.overlay = enabled;
    if (enabled !== this.shown) this.setShown(enabled);
    if (!enabled) return;

    this.elapsed += delta;
    this.frames += 1;
    if (delta > this.worst) this.worst = delta;
    if (this.elapsed < SAMPLE_SECONDS) return;

    const info = this.world.renderer.info.render;
    const fps = this.frames / this.elapsed;
    const frameMs = (this.elapsed / this.frames) * 1000;
    const worstMs = this.worst * 1000;
    entity.setValue(DevStats, 'fps', fps);
    entity.setValue(DevStats, 'frameMs', frameMs);
    entity.setValue(DevStats, 'worstFrameMs', worstMs);
    entity.setValue(DevStats, 'drawCalls', info.calls);
    entity.setValue(DevStats, 'triangles', info.triangles);

    const text = `${fps.toFixed(0)} fps  ${frameMs.toFixed(1)} ms (worst ${worstMs.toFixed(1)})  ${info.calls} calls  ${info.triangles} tris`;
    debugLog.live.fps = Math.round(fps);
    debugLog.live.frameMs = Number(frameMs.toFixed(1));
    debugLog.live.drawCalls = info.calls;
    if (this.domLine && !devPartsOff.has('page')) this.domLine.textContent = text;
    if (!devPartsOff.has('panel')) this.panelLine?.setProperties({ text });

    this.elapsed = 0;
    this.frames = 0;
    this.worst = 0;
  }

  private setShown(on: boolean): void {
    this.shown = on;
    this.elapsed = 0;
    this.frames = 0;
    this.worst = 0;
    if (this.domLine) this.domLine.hidden = !on;
    if (!on) delete debugLog.live.fps;
    this.panelLine?.setProperties({ display: on ? 'flex' : 'none' });
  }
}
