import type { Entity } from '@iwsdk/core';
import { AppState } from '../app-state-component.js';
import { feedback } from '../input/feedback.js';
import { statusBus } from './status-bus.js';

/**
 * What a result is: info (just tell), done (something was added or set),
 * deleted, or error (it did not happen). done, deleted and error also
 * sound and buzz, at `at` when given; error shows as an error toast.
 */
export type SayKind = 'info' | 'done' | 'deleted' | 'error';

type At = Parameters<typeof feedback.emit>[2];
const SOUND = { done: 'commit', deleted: 'delete', error: 'error' } as const;

/**
 * The one way to report the result of an action. The text goes to
 * AppState.message (the wrist status, kept for diagnostics), and the status
 * bus decides how long it shows.
 */
export function say(app: Entity | undefined | null, text: string, kind: SayKind = 'info', at?: At): void {
  if (kind !== 'info') feedback.emit(SOUND[kind], 'right', at);
  if (kind === 'error') statusBus.error(text, performance.now());
  app?.setValue(AppState, 'message', text);
}
