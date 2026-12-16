import { profiler } from './frame-profiler.js';
import { skipInnerHitTests } from '../ui/panel-hit-tests.js';
import {
  createSystem,
  PanelUISystem,
  SceneUnderstandingSystem,
  UIKitDocument,
  type Entity,
  type Object3D,
  type World,
} from '@iwsdk/core';

/** Frames between full scene walks for UIKit documents (a new scene-asset panel waits at most this long). */
const DOCUMENT_REFRESH_FRAMES = 30;
/** SceneUnderstanding reads the room's planes and meshes every this many frames. */
const SCENE_UNDERSTANDING_EVERY = 3;

/** Per-frame work the headset report showed as a steady cost, made cheaper. For the debug report. */
export const lighterSystems = { documents: 0, documentsUpdated: 0 };

/**
 * Two of IWSDK's systems do steady main-thread work each frame that this app
 * does not need at that rate (on Quest the main thread, not the GPU, sets the
 * frame rate once the scan is drawn at reduced resolution):
 *
 * - PanelUI walks the whole scene and camera every frame to find UIKit
 *   documents, then updates every one, hidden panels included. Here the
 *   documents are found again every DOCUMENT_REFRESH_FRAMES frames (and when a
 *   panel entity is added or one is disposed), and only shown ones update; a
 *   hidden panel catches up on its first frame back.
 *   Each panel found is also trimmed for hit tests once (skipInnerHitTests).
 * - SceneUnderstanding re-reads every detected plane and mesh each frame. The
 *   app uses them to align and to read the room, never to hold something to an
 *   anchor (no XRAnchor component), so every third frame is plenty.
 *
 * Call before guardSystems, which wraps the update in place.
 */
export function lightenSystems(world: World): void {
  const panels = world.getSystem(PanelUISystem) as unknown as
    | {
        update: (delta: number) => void;
        scene: Object3D;
        camera: Object3D;
        queries: { configuredPanels: { entities: Set<unknown> } };
      }
    | undefined;
  if (panels) {
    const docs: UIKitDocument[] = [];
    const labels = new WeakMap<UIKitDocument, string>();
    const collect = (o: Object3D) => {
      if (o instanceof UIKitDocument && !o.disposed) docs.push(o);
    };
    let frame = 0;
    let panelCount = -1;
    panels.update = function (delta: number) {
      const count = this.queries.configuredPanels.entities.size;
      if (frame++ % DOCUMENT_REFRESH_FRAMES === 0 || count !== panelCount || docs.some((d) => d.disposed)) {
        const token = profiler.begin('find panels (scene walk)');
        panelCount = count;
        docs.length = 0;
        this.scene.traverse(collect);
        this.camera.traverse(collect);
        lighterSystems.documents = docs.length;
        for (const doc of docs)
          if (!labels.has(doc)) {
            labels.set(doc, `panel: ${panelName(doc)}`);
            // Once per panel, after the systems have attached their listeners.
            skipInnerHitTests(doc);
          }
        profiler.end(token);
      }
      let updated = 0;
      for (const doc of docs) {
        if (doc.disposed || !shown(doc)) continue;
        const token = profiler.begin(labels.get(doc) ?? 'panel');
        doc.rootElement.update?.(delta * 1000);
        profiler.end(token);
        updated++;
      }
      lighterSystems.documentsUpdated = updated;
    };
  }
  const scene = world.getSystem(SceneUnderstandingSystem) as unknown as
    { update: (delta: number, time: number) => void } | undefined;
  if (scene) {
    const update = scene.update;
    let frame = 0;
    scene.update = function (delta: number, time: number) {
      if (frame++ % SCENE_UNDERSTANDING_EVERY === 0) update.call(this, delta, time);
    };
  }
}

/**
 * three recomputes every object's world matrix every frame: an object whose
 * matrixAutoUpdate is on (the default, the scene and the level root included)
 * forces its whole subtree, so the closed panels (about 1,350 of the scene's
 * 1,500 objects) were recomputed every frame though nothing draws them (0.7 ms
 * a frame on Quest). The scene and the level root never move (IWSDK creates
 * the root at the origin), so they keep a fixed matrix, and each top-level
 * object under them skips matrix updates while hidden. Runs after every other
 * system, so an object shown this frame is placed before it is drawn;
 * setPanelActive turns updates back on at once for the panel layers drawn
 * earlier in the frame.
 */
export class HiddenMatricesSystem extends createSystem({}) {
  init(): void {
    const pin = (o: Object3D | undefined) => {
      if (!o) return;
      o.matrixAutoUpdate = false;
      o.updateMatrix();
    };
    pin(this.world.scene);
    const pinLevel = (level: Entity | null | undefined) => pin(level?.object3D);
    pinLevel(this.world.activeLevel.peek());
    this.cleanupFuncs.push(this.world.activeLevel.subscribe(pinLevel));
  }

  update(): void {
    for (const child of this.world.scene.children) child.matrixWorldAutoUpdate = child.visible;
    const level = this.world.activeLevel.peek()?.object3D;
    if (level) for (const child of level.children) child.matrixWorldAutoUpdate = child.visible;
  }
}

/** The nearest name up the tree, for the profile. */
function panelName(o: Object3D): string {
  for (let p: Object3D | null = o; p; p = p.parent) if (p.name) return p.name;
  return 'unnamed';
}

/** Visible all the way up (a hidden panel or a hidden parent). */
function shown(o: Object3D): boolean {
  for (let p: Object3D | null = o; p; p = p.parent) if (!p.visible) return false;
  return true;
}
