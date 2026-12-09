import { moveWall } from './ops.js';
import type { PlanStore } from './store.js';
import type { Vec2 } from './geom2d.js';

/**
 * One step of sliding a wall across itself while dragging. `current` is how
 * far (inches, along `normal`) the wall has really moved since the drag
 * began; `target` is where the hand wants it. Returns where the wall now is:
 * `target` when the plan accepted the move, `current` when it refused (a door
 * would no longer fit), so the next step is measured from where the wall
 * really stands and backing off works.
 */
export function slideWallTo(store: Pick<PlanStore, 'edit'>, wallId: string, normal: Vec2, current: number, target: number): number {
  const step = target - current;
  if (step === 0) return current;
  const ok = store.edit('Move wall', (d) => {
    moveWall(d, wallId, { x: normal.x * step, y: normal.y * step });
    return true;
  });
  return ok ? target : current;
}
