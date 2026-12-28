/** The three first steps a new person does for real: open the menu, add a wall, move it. Shown once. */
export const FIRST_STEP = { off: 0, menu: 1, wall: 2, move: 3, done: 4 } as const;

export interface FirstStepsNow {
  /** The wrist menu has been up long enough to read. */
  menuSeen: boolean;
  /** Planned walls now, and when the steps began. */
  walls: number;
  wallsAtStart: number;
  /** A planned wall was selected and then ended up somewhere else. */
  moved: boolean;
}

/** The step after what just happened. Doing a later step early skips the ones before it. */
export function nextFirstStep(step: number, now: FirstStepsNow): number {
  if (step === FIRST_STEP.off || step === FIRST_STEP.done) return step;
  if (step === FIRST_STEP.move) return now.moved ? FIRST_STEP.done : step;
  if (now.walls > now.wallsAtStart) return FIRST_STEP.move;
  return step === FIRST_STEP.menu && now.menuSeen ? FIRST_STEP.wall : step;
}

export function firstStepCard(step: number, drawing: boolean, selected: boolean, hands: boolean) {
  const press = hands ? 'pinch' : 'pull the trigger';
  switch (step) {
    case FIRST_STEP.menu:
      return { count: 'STEP 1 OF 3', heading: 'Open your menu', button: 'Skip',
        body: 'Raise your left wrist and turn it toward you, like checking a watch.' };
    case FIRST_STEP.wall:
      return { count: 'STEP 2 OF 3', heading: 'Add a wall', button: 'Skip',
        body: drawing
          ? `Point at the floor and ${press} where the wall starts. Then ${press} where it ends.`
          : 'On your wrist, choose Add, then Wall.' };
    case FIRST_STEP.move:
      return { count: 'STEP 3 OF 3', heading: 'Move your wall', button: 'Skip',
        body: drawing
          ? 'Raise your left wrist and press Done to stop drawing.'
          : selected
            ? hands ? 'Pinch the wall again and hold. Move your hand, then let go.' : 'Hold the trigger on the wall. Move your hand, then let go.'
            : `Point at the wall and ${press} to select it.` };
    default:
      return { count: 'ALL SET', heading: 'That is all you need to start', button: 'Done',
        body: 'Ask AI, on your wrist, can build any item you describe. See these steps again any time in Settings.' };
  }
}

const KEY = 'bp:first-steps';
export function firstStepsSeen(): boolean {
  try { return localStorage.getItem(KEY) === 'done'; } catch { return true; }
}
export function rememberFirstSteps(): void {
  try { localStorage.setItem(KEY, 'done'); } catch { /* storage off: shown again next time */ }
}
