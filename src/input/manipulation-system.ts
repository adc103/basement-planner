import { createSystem, InputComponent, Vector3, type Object3D, type UIKit, type UIKitMLAsset } from '@iwsdk/core';
import { feedback } from './feedback.js';
import { interaction } from './interaction-router.js';
import { smoothFactor } from '../core/dragReach.js';

export function stickAxis(value: number, deadzone = 0.18): number {
  return Math.abs(value) <= deadzone ? 0 : Math.sign(value) * (Math.abs(value) - deadzone) / (1 - deadzone);
}

/** Panel manipulation and scrolling share the router's priority. Object edits
 * keep their existing transactional plan operations in EditToolsSystem. */
export class ManipulationSystem extends createSystem({}) {
  private held: Object3D | null = null;
  private thread?: UIKit.Container | null;
  private readonly offset = new Vector3();
  private readonly target = new Vector3();
  private readonly position = new Vector3();
  private readonly head = new Vector3();
  private distance = 0;

  init(): void {
    this.thread = this.world.getSceneObject<UIKitMLAsset>('workspace')?.getElementById<UIKit.Container>('ai-thread');
  }

  update(delta: number): void {
    const { gripPanel, gripHand } = interaction;
    if (gripPanel && gripHand) {
      const origin = interaction.gripOrigin, dir = interaction.gripDirection;
      if (this.held !== gripPanel) {
        this.held = gripPanel;
        feedback.emit('hover',gripHand);
        gripPanel.getWorldPosition(this.position);
        this.offset.copy(this.position).sub(origin);
        this.distance = this.offset.dot(dir);
        this.offset.addScaledVector(dir, -this.distance);
      }
      const y = this.input.xr.gamepads[gripHand]?.getAxesValues(InputComponent.Thumbstick)?.y ?? 0;
      if (stickAxis(y)) this.distance = Math.max(0.45, Math.min(2.5, this.distance - stickAxis(y) * delta * 1.35));
      this.target.copy(origin).addScaledVector(dir, this.distance).add(this.offset);
      this.position.lerp(this.target, smoothFactor(delta, this.position.distanceTo(this.target) / Math.max(delta, 0.001)));
      gripPanel.position.copy(this.position);
      gripPanel.parent?.worldToLocal(gripPanel.position);
      this.player.head.getWorldPosition(this.head);
      this.head.y = this.position.y;
      if (this.head.distanceToSquared(this.position) > 0.001) gripPanel.lookAt(this.head);
      return;
    }
    this.held = null;
    if (interaction.hoveredPanel !== 'workspace' || interaction.objectDrag || !this.thread) return;
    const y = stickAxis(this.input.xr.gamepads.right?.getAxesValues(InputComponent.Thumbstick)?.y ?? 0);
    if (!y) return;
    const position = this.thread.scrollPosition.peek()[1];
    const next = Math.max(0, Math.min(this.thread.maxScrollPosition.peek()[1] ?? 0, position + y * delta * 520));
    if (next !== position) this.thread.scrollPosition.value = [0, next];
  }
}
