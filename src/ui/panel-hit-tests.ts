import { UIKit, type Object3D } from '@iwsdk/core';

const POINTER_EVENTS = [
  'pointerenter',
  'pointerleave',
  'pointerover',
  'pointerout',
  'pointermove',
  'pointerdown',
  'pointerup',
  'pointercancel',
  'click',
  'dblclick',
  'contextmenu',
  'wheel',
];

/** Listeners as three's EventDispatcher keeps them (what the pointer-events library reads too). */
function listeners(o: Object3D): Record<string, unknown[] | undefined> | undefined {
  return (o as { _listeners?: Record<string, unknown[] | undefined> })._listeners;
}

function interactive(o: Object3D): boolean {
  const l = listeners(o);
  return !!l && POINTER_EVENTS.some((type) => !!l[type]?.length);
}

function anyInteractive(o: Object3D): boolean {
  let found = false;
  o.traverse((c) => (found ||= interactive(c)));
  return found;
}

/**
 * Hit-test only what can respond. IWSDK marks a panel's root `pointerEvents:
 * 'auto'`, which every element inherits, so each pointer (ray, grab, touch,
 * per hand) tested every element of every open panel each frame: labels,
 * icons and the containers inside buttons included. The button behind them
 * takes the hit, hover style and click either way. So the children of a button
 * (an element with a click listener) that hold nothing interactive, and any
 * text without listeners, are set to `pointerEvents: 'none'` through UIKit
 * (which still hides what is not displayed). About half the hit-test work on a
 * Settings-sized panel. Runtime-built UI already does this for its text.
 */
export function skipInnerHitTests(root: Object3D): void {
  root.traverse((o) => {
    if (!(o instanceof UIKit.Component)) return;
    if (listeners(o)?.click?.length) {
      for (const child of o.children)
        if (child instanceof UIKit.Component && !anyInteractive(child)) child.setProperties({ pointerEvents: 'none' });
    } else if (o instanceof UIKit.Text && !interactive(o)) o.setProperties({ pointerEvents: 'none' });
  });
}

/**
 * A fingertip or controller tip within 20 cm of a panel is measured against
 * every element in it, by inverting the element's matrix. An element with no
 * height (a row whose buttons are all hidden) has no inverse, so its distance
 * came back NaN, which the SDK's hover check reads as "touching": the ray was
 * switched off and the whole panel stopped taking presses until the hand
 * moved away. Nothing can touch an element with no area, so leave it out.
 */
export function skipEmptyTouchTests(root: Object3D): void {
  root.traverse((o) => {
    if (!(o instanceof UIKit.Component) || !o.spherecast) return;
    const cast = o.spherecast;
    o.spherecast = (sphere, hits) => {
      const size = o.size.peek();
      if (size && size[0] > 0 && size[1] > 0) cast(sphere, hits);
    };
  });
}
