const DRAFT_LIMIT = 500;

/** The composer is the source of truth for both the system keyboard and the
 * in-app keyboard. Native edits can reach the DOM while XR frames are paused. */
export class WorkspaceInput {
  private readonly input: HTMLInputElement;
  private session: XRSession | null = null;
  private poll?: ReturnType<typeof setInterval>;
  private lastRead = '';

  constructor(doc: Document, private readonly onText: (value: string) => void) {
    const input = this.input = doc.createElement('input');
    input.type = 'text';
    input.inputMode = 'text';
    input.maxLength = DRAFT_LIMIT;
    input.autocomplete = 'off';
    input.setAttribute('aria-label', 'Design request');
    // Give the OS a rendered, on-screen DOM editing target. The immersive
    // compositor displays the spatial chat while this native field has focus.
    Object.assign(input.style, {
      position: 'fixed', top: '8px', left: '8px', width: 'min(320px, 80vw)',
      height: '36px', zIndex: '1', fontSize: '16px',
    });
    for (const event of ['input', 'change', 'compositionend', 'blur']) input.addEventListener(event, this.read);
  }

  open(text: string, session: XRSession | null): void {
    this.write(text);
    this.input.ownerDocument.body.append(this.input);
    this.session = session;
    this.session?.addEventListener('visibilitychange', this.read);
    this.input.ownerDocument.addEventListener('visibilitychange', this.read);
  }

  write(text: string): void {
    if (this.input.value !== text) this.input.value = text;
    this.lastRead = this.input.value;
  }

  read = (): void => {
    if (!this.input.isConnected || this.lastRead === this.input.value) return;
    this.lastRead = this.input.value;
    this.onText(this.lastRead);
  };

  /** Keep a native text target for hardware keyboards as well as Quest typing. */
  focus(text = this.lastRead): boolean {
    if (!this.input.isConnected || this.input.disabled) return false;
    const session = this.session as (XRSession & { isSystemKeyboardSupported?: boolean }) | null;
    // The native keyboard can dismiss without blurring its DOM target. Re-focus
    // synchronously from the click and seed both the initial and current value
    // before Quest opens its editor, rather than opening a stale/empty field.
    this.write(text);
    if (this.input.ownerDocument.activeElement === this.input) this.input.blur();
    this.input.defaultValue = text;
    this.write(text);
    this.input.setSelectionRange(text.length, text.length);
    this.input.focus({ preventScroll: true });
    if (this.input.ownerDocument.activeElement !== this.input) return false;
    this.poll ??= setInterval(this.read, 80);
    return session?.isSystemKeyboardSupported !== false;
  }

  setEnabled(enabled: boolean): void {
    this.input.disabled = !enabled;
  }

  blur(): void {
    this.read();
    this.input.blur();
  }

  close(): void {
    this.blur();
    clearInterval(this.poll);
    this.poll = undefined;
    this.session?.removeEventListener('visibilitychange', this.read);
    this.session = null;
    this.input.ownerDocument.removeEventListener('visibilitychange', this.read);
    this.input.remove();
  }
}
