import { HISTORY_LIMIT, rememberOlderTurn, type AIProgress, type AITurn } from '../ai/service.js';
import type { PlanSession } from '../app/planSession.js';

/**
 * The AI request in flight and the conversation it belongs to: which request
 * is current (a late answer to a cancelled one is dropped), its stage and
 * clock, the chat bubble it answers, and the turns sent with the next request.
 */
export class WorkspaceRequest<Message = unknown> {
  /** The last turns, in full. */
  readonly history: AITurn[] = [];
  /** Earlier turns, summarized. */
  olderHistory = '';
  progress?: AIProgress;
  /** The user's bubble for the request in flight, taken back if it fails. */
  message?: Message;
  private controller: AbortController | null = null;
  private session?: PlanSession;
  private startedAt = 0;
  private shownSeconds = -1;

  get busy(): boolean {
    return !!this.controller;
  }

  /** Seconds since the request started. */
  get seconds(): number {
    return (performance.now() - this.startedAt) / 1000;
  }

  start(session: PlanSession, message: Message | undefined): AbortController {
    const request = new AbortController();
    this.controller = request;
    this.session = session;
    this.message = message;
    session.aiRequestPending = true;
    this.startedAt = performance.now();
    return request;
  }

  /** Still the request in flight, not cancelled or replaced. */
  current(request: AbortController): boolean {
    return this.controller === request && !request.signal.aborted;
  }

  setStage(stage: AIProgress): void {
    this.progress = stage;
    this.shownSeconds = -1;
  }

  /** Whole seconds elapsed when they changed since last asked, else null. */
  tick(): number | null {
    if (!this.progress) return null;
    const seconds = Math.floor(this.seconds);
    if (seconds === this.shownSeconds) return null;
    this.shownSeconds = seconds;
    return seconds;
  }

  /** The seconds last shown, for streamed thoughts. */
  get shown(): number {
    return this.shownSeconds;
  }

  /** End request if it is still in flight. True when it was. */
  end(request: AbortController): boolean {
    if (this.controller !== request) return false;
    this.clear();
    return true;
  }

  /** Cancel whatever is in flight. Returns its bubble, to take back. */
  cancel(): Message | undefined {
    const message = this.message;
    this.controller?.abort();
    this.clear();
    return message;
  }

  /** Remember a finished turn for the next request. */
  remember(prompt: string, reply: string): void {
    this.history.push({ prompt, reply });
    if (this.history.length > HISTORY_LIMIT)
      this.olderHistory = rememberOlderTurn(this.olderHistory, this.history.shift()!);
  }

  forget(): void {
    this.history.length = 0;
    this.olderHistory = '';
  }

  private clear(): void {
    if (this.session) this.session.aiRequestPending = false;
    this.session = undefined;
    this.controller = null;
    this.message = undefined;
    this.progress = undefined;
  }
}
