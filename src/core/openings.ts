import type { Plan, Room } from './plan.js';
import type { RoomFace } from './rooms.js';

/** Sizes offered for new doors. */
export const DOOR_SIZES: { width: number; door: boolean; label: string }[] = [
  { width: 30, door: true, label: '30 in door' },
  { width: 32, door: true, label: '32 in door' },
  { width: 36, door: true, label: '36 in door' },
  { width: 36, door: false, label: '36 in opening' },
];
export const DOOR_HEIGHT = 80;

export interface WindowSize {
  id: string;
  /** On the button. */
  label: string;
  width: number;
  height: number;
  sill: number;
  hint?: string;
}
/** Sizes offered for new windows, inches. */
export const WINDOW_SIZES: WindowSize[] = [
  { id: 'hopper', label: '32 x 16 in', width: 32, height: 16, sill: 62, hint: 'High basement window, 32 x 16 in.' },
  { id: 'medium', label: '36 x 36 in', width: 36, height: 36, sill: 42 },
  { id: 'wide', label: '60 x 36 in', width: 60, height: 36, sill: 42 },
  // US model code (IRC R310): opens to at least 5.7 sq ft, 24 in high, 20 in wide, sill 44 in or lower.
  { id: 'egress', label: 'Egress', width: 36, height: 48, sill: 36, hint: 'Egress window, 36 x 48 in. To count as a way out it must usually open to 5.7 sq ft, sill 44 in or lower. Check your local code.' },
];
export const windowSize = (id?: string | null): WindowSize => WINDOW_SIZES.find((w) => w.id === id) ?? WINDOW_SIZES[1]!;

/**
 * A bedroom with no window you could climb out of. The hole has to be big enough for the opening the US model
 * code asks for (IRC R310); how far the window opens is up to the one you buy. Real windows count too.
 */
export function needsEgress(plan: Pick<Plan, 'walls' | 'openings'>, room: Pick<Room, 'name'>, face: Pick<RoomFace, 'nodeIds'>): boolean {
  if (!/\bbed ?room\b/i.test(room.name)) return false;
  const sides = new Set(face.nodeIds.map((id, i) => [id, face.nodeIds[(i + 1) % face.nodeIds.length]!].sort().join('|')));
  const walls = new Set(plan.walls.filter((w) => !w.demolish && sides.has([w.a, w.b].sort().join('|'))).map((w) => w.id));
  return !plan.openings.some((o) => o.type === 'window' && walls.has(o.wallId) &&
    o.width >= 20 && o.height >= 24 && o.width * o.height >= 5.7 * 144 && o.sill <= 44);
}
