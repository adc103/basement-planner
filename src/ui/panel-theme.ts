import { theme } from '@pmndrs/uikit-horizon';
import { PALETTE as P } from './palette.js';

/** One theme color: the kit reads it as `.value`. */
interface Leaf { value: unknown }

function paint(leaf: unknown, color: string): void {
  Object.defineProperty(leaf as Leaf, 'value', { configurable: true, get: () => color });
}

/**
 * How buttons look when you point at, press or cannot use them, for every panel at once. The kit's own
 * steps are too faint to see in a headset, and it draws any disabled button in a gray brighter than the
 * ones you can use.
 */
export function stylePanels(): void {
  const { primary, secondary, tertiary, negative } = theme.component.button;
  paint(primary.background.fill.hovered, P.primaryHover);
  paint(primary.background.fill.pressed, P.primaryPressed);
  for (const quiet of [secondary, tertiary]) {
    paint(quiet.background.fill.hovered, P.line);
    paint(quiet.background.fill.pressed, P.pressed);
  }
  // The kit uses the negative button's disabled colors for every variant.
  paint(negative.background.fill.disabled, P.off);
  paint(negative.label.disabled, P.offText);
}
