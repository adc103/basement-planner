/**
 * What a color drawn in the room means. Every guide, handle, outline and cursor uses these, so the same color
 * always says the same thing. Finishes, paint and models are the plan itself and keep their own.
 */
export const ROOM_COLOR = {
  /** Something you can take: what you point at, and handles. */
  pick: 0x38bdf8,
  /** What is selected. */
  selected: 0xa2e9ff,
  /** What you are holding, and lengths you are measuring. */
  held: 0xfacc15,
  /** Lined up: it snapped to something, or this is where it will go. */
  aligned: 0x46e2bc,
  /** It overlaps something or is only a guess. You can still do it. */
  warn: 0xff994e,
  /** Will be removed, or cannot go here. */
  remove: 0xef4444,
  /** Nothing yet: a free cursor and helper lines. */
  neutral: 0xe5e7eb,
} as const;
