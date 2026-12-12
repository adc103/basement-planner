export interface StatusContext {
  errorToast?: string;
  transientToast?: string;
  activeDragText?: string;
  modalMode?: string;
  reviewSummary?: string;
  reviewFeedback?: string;
  toolHint?: string;
  selectionSummary?: string;
}

/** The same priority applies to wrist status and its transient toast. */
export function resolveStatus(s: StatusContext): string {
  return s.errorToast || s.modalMode || s.activeDragText || s.transientToast ||
    s.reviewFeedback || s.reviewSummary || s.selectionSummary || s.toolHint || '';
}

export const ERROR_MS = 4000;
export const CONFIRM_MS = 3500;

/** Last action stays available in AppState.message for diagnostics; only its
 * presentation expires. Producers can publish an error or drag explicitly. */
export class StatusBus {
  readonly context: StatusContext = {};
  private lastMessage = '';
  private errorUntil = 0;
  private transientUntil = 0;

  observe(text: string, now: number, contextual = false): void {
    if (text === this.lastMessage) return;
    this.lastMessage = text;
    if (contextual) { this.clearTransient(); return; }
    if (/^(Could not|Cannot|Can.t|No room|That .* (does not fit|is missing or locked)|Your plan is not being saved|Something went wrong)/i.test(text)) this.error(text,now);
    else if(text)this.confirm(text,now);
  }
  confirm(text: string, now: number): void {
    this.context.transientToast = text;
    this.transientUntil = now + CONFIRM_MS;
  }
  error(text: string, now: number): void {
    this.context.errorToast = text;
    this.errorUntil = now + ERROR_MS;
  }
  clearTransient(): void {
    this.context.transientToast = this.context.reviewFeedback = '';
    this.transientUntil = 0;
  }
  expire(now: number): void {
    if (now >= this.errorUntil) this.context.errorToast = '';
    if (now >= this.transientUntil) this.clearTransient();
  }
  resolve(now: number): string {
    this.expire(now);
    return resolveStatus(this.context);
  }
  toast(now:number):string {
    const text=this.resolve(now);
    return text && (text===this.context.errorToast || text===this.context.transientToast) ? text : '';
  }
  /** The wrist status and floating toast are mutually exclusive. On a
   * bounded handoff, a resting contextual hint can also be shown. */
  wristToast(now: number, visible: boolean, waiting: boolean, handoff: boolean): string {
    if (visible) return '';
    return this.toast(now) || (waiting ? 'Thinking...' : handoff ? this.resolve(now) : '');
  }
  reset(): void {
    this.lastMessage = '';
    this.clearTransient();
    this.context.errorToast = this.context.activeDragText = this.context.modalMode = '';
    this.errorUntil = 0;
  }
}
export const statusBus = new StatusBus();
