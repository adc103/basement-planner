/**
 * An edit that would break the plan (a door left hanging off a wall, two
 * doors on top of each other). Thrown inside a store edit, it cancels the
 * whole edit and the store reports the message.
 */
export class EditBlocked extends Error {}
