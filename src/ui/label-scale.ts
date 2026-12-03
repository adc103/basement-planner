import { createSystem, Vector3 } from '@iwsdk/core';
import { READABLE, scaleReadable } from './text-sprite.js';

/** Keeps labels out in the room readable from a distance (see `scaleReadable`). */
export class LabelScaleSystem extends createSystem({}) {
  private head = new Vector3();

  update(): void {
    if (!READABLE.size) return;
    this.player.head.getWorldPosition(this.head);
    scaleReadable(this.head);
  }
}
