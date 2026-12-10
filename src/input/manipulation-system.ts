import { createSystem, InputComponent, type UIKit, type UIKitMLAsset } from '@iwsdk/core';
import { interaction } from './interaction-router.js';

export function stickAxis(value: number, deadzone = 0.18): number {
  return Math.abs(value) <= deadzone ? 0 : Math.sign(value) * (Math.abs(value) - deadzone) / (1 - deadzone);
}

/** Panel manipulation and scrolling share the router's priority. Object edits
 * keep their existing transactional plan operations in EditToolsSystem. */
export class ManipulationSystem extends createSystem({}) {
  private thread?: UIKit.Container | null;

  init(): void {
    this.thread = this.world.getSceneObject<UIKitMLAsset>('workspace')?.getElementById<UIKit.Container>('ai-thread');
  }

  update(delta: number): void {
    if (interaction.gripHand) return;
    if (interaction.hoveredPanel !== 'workspace' || interaction.objectDrag || !this.thread) return;
    const y = stickAxis(this.input.xr.gamepads.right?.getAxesValues(InputComponent.Thumbstick)?.y ?? 0);
    if (!y) return;
    const position = this.thread.scrollPosition.peek()[1];
    const next = Math.max(0, Math.min(this.thread.maxScrollPosition.peek()[1] ?? 0, position + y * delta * 520));
    if (next !== position) this.thread.scrollPosition.value = [0, next];
  }
}
