// A live media query also handles a preference change during a session.
const reduced = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : undefined;

export function reducedMotion(): boolean {
  return reduced?.matches ?? false;
}
