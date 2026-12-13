/** Two distinct presses are required; zero means disarmed, even at startup. */
export const START_OVER_CONFIRM_MS = 15000;

/** A nonzero deadline arms the first press; zero confirms a live second press. */
export function nextStartOverDeadline(deadline: number, now: number): number {
  return deadline > 0 && now < deadline ? 0 : now + START_OVER_CONFIRM_MS;
}
