import { say } from '../app/say.js';
import { createSystem } from '@iwsdk/core';
import { AppState } from '../app-state-component.js';
import { captureService } from './capture-service.js';

/**
 * Mirrors the imported capture into AppState (so the menu, tests and the CLI
 * can see it), restores a saved capture on start, and handles the test hook
 * that imports the synthetic fixture. Showing it in AR comes with alignment.
 */
export class CaptureSystem extends createSystem({
  app: { required: [AppState] },
}) {
  private pending: { loaded: boolean; info: string; message: string } | null = null;

  init(): void {
    this.cleanupFuncs.push(
      captureService.subscribe((c, status) => {
        this.pending = {
          loaded: !!c,
          info: c ? `${c.meta.name}|${c.analysis.floorAreaM2.toFixed(1)}|${c.analysis.triangles}` : '',
          message: status,
        };
      }),
    );
    void captureService.restore();
  }

  update(): void {
    const app = this.queries.app.entities.values().next().value;
    if (!app) return;
    if (app.getValue(AppState, 'captureFixtureRequested')) {
      app.setValue(AppState, 'captureFixtureRequested', false);
      const file = app.getValue(AppState, 'captureFixtureFile') || 'capture-fixture.zip';
      void fetch(`${import.meta.env.BASE_URL}test/${file}`)
        .then((r) => r.arrayBuffer())
        .then((b) => captureService.importZip(new Uint8Array(b), file));
    }
    const want = app.getValue(AppState, 'scanPoseRequested');
    if (want && captureService.current) {
      app.setValue(AppState, 'scanPoseRequested', '');
      // "yaw,x,y" places it (like by hand); "candidate:yaw,x,y" only proposes it.
      const candidate = want.startsWith('candidate:');
      const [yawDeg, x, y] = want.replace('candidate:', '').split(',').map(Number);
      const pose = { yaw: (yawDeg! * Math.PI) / 180, x: x!, y: y! };
      if (candidate) captureService.setCandidate(pose);
      else captureService.setPose(pose);
    }
    if (app.getValue(AppState, 'captureClearRequested')) {
      app.setValue(AppState, 'captureClearRequested', false);
      void captureService.remove();
    }
    if (this.pending) {
      app.setValue(AppState, 'captureLoaded', this.pending.loaded);
      app.setValue(AppState, 'captureInfo', this.pending.info);
      if (this.pending.message) say(app, this.pending.message);
      this.pending = null;
    }
  }
}
