/**
 * Every color on a headset panel. Panels are the kit's dark gray; these sit on it.
 * tests/palette.test.ts fails when a panel uses anything else. Room things (paint samples, guides,
 * handles) have their own colors: they are not panels.
 */
export const PALETTE = {
  /** Text, icons and the thumb of a switch. */
  ink: '#f4f4f5',
  /** Second-level text: hints, headings over a group, details. */
  muted: '#c3c6cb',
  /** On, selected in place, or good. Never just decoration. */
  accent: '#46c29b',
  /** Errors, and what a suggestion leaves out. */
  danger: '#f87171',
  /** Working on it. */
  busy: '#f6b94f',
  /** A well in the panel: the chat thread, a field, a status card. */
  inset: '#1f2022',
  /** A card or bubble in a well. */
  raised: '#36383b',
  /** A button on a card (the kit's own buttons are this on a panel). */
  button: '#4a4c50',
  /** Pointed at. Also borders. */
  line: '#62656a',
  /** Pressed. Also a switch that is off, so it still shows on a button you point at. */
  pressed: '#7b7e83',
  /** The main action, pointed at and pressed, and the text on it. */
  primaryHover: '#ffffff',
  primaryPressed: '#c3c6cb',
  onPrimary: '#272727',
  /** A button you cannot use now: it fades into the panel. */
  off: '#333436',
  offText: '#85888c',
} as const;

/** Text sizes, in the panel's own units. */
export const TEXT = { small: 15, body: 17, title: 21, large: 28 } as const;
