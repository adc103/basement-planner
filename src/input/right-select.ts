import { interaction } from './interaction-router.js';
import type { XRInputManager } from '@iwsdk/core';

export interface RightSelectEvent {
  /** True when the select pressed a panel button, so tools should ignore it. */
  pressedUi: boolean;
  /** The right input is a tracked hand (pinch) rather than a controller. */
  isHand: boolean;
}

/**
 * Turns IWSDK's right select state (trigger or pinch) into one event per
 * press, delivered on release. The interaction router flags presses that touch a panel so tools can ignore them.
 */
export class RightSelectTracker {
  private active = false;
  private hitUi = false;

  reset(): void { this.active = false; this.hitUi = false; }

  /**
   * Call once per frame. `onStart` runs on the press (capture the cursor
   * there); the returned event comes on release.
   */
  update(
    input: XRInputManager,
    session: XRSession | null,
    onStart?: () => void,
  ): RightSelectEvent | null {
    const sel = input.getSelectState('right');
    if (sel.start) {
      this.active = true;
      this.hitUi = false;
      onStart?.();
    }
    if (this.active && interaction.selectBlocked) this.hitUi = true;
    if (!sel.end || !this.active) return null;
    this.active = false;
    let isHand = false;
    for (const source of session?.inputSources ?? []) {
      if (source.handedness === 'right') isHand = source.hand != null;
    }
    return { pressedUi: this.hitUi, isHand };
  }
}
