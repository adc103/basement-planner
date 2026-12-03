import type { Finish } from './plan.js';
import type { RoomSummary } from './plan2d.js';

/** Extra flooring to buy for cuts and mistakes. */
export const WASTE = 0.1;

export interface FinishTotal {
  finish: Finish;
  areaSqFt: number;
  /** Area to buy including waste, rounded up to a whole square foot. */
  buySqFt: number;
}

/** Floor area per finish across named rooms (rooms with no finish are left out). */
export function finishTotals(rooms: RoomSummary[]): FinishTotal[] {
  const by = new Map<Finish, number>();
  for (const r of rooms) {
    if (r.finish === 'none') continue;
    by.set(r.finish, (by.get(r.finish) ?? 0) + r.areaSqFt);
  }
  return [...by.entries()]
    .map(([finish, areaSqFt]) => ({ finish, areaSqFt, buySqFt: Math.ceil(areaSqFt * (1 + WASTE)) }))
    .sort((a, b) => b.areaSqFt - a.areaSqFt);
}
