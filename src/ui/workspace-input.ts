const DRAFT_LIMIT = 500;

/** A fresh native editing target per keyboard session. XR may pause while editing. */
export class WorkspaceInput {
  private input?: HTMLTextAreaElement;
  private session: XRSession | null = null;
  private poll?: ReturnType<typeof setInterval>;
  private lastRead = '';
  private enabled = true;
  private focusedAt = -Infinity;
  private seedText = '';
  private imeStartedBlank = false;
  private editedSeed = false;
  private sawInputSinceFocus = false;

  constructor(private readonly doc: Document, private readonly onText: (value: string) => void) {}

  private mount(text: string): HTMLTextAreaElement {
    this.unmount();
    const input = this.input = this.doc.createElement('textarea');
    input.rows = 1;
    input.inputMode = 'text';
    input.maxLength = DRAFT_LIMIT;
    input.autocomplete = 'off';
    input.disabled = !this.enabled;
    input.setAttribute('aria-label', 'Design request');
    Object.assign(input.style, {
      position: 'fixed', top: '8px', left: '8px', width: 'min(320px, 80vw)',
      height: '36px', zIndex: '1', fontSize: '16px',
    });
    input.defaultValue = input.value = this.lastRead = text;
    input.addEventListener('input', this.onInput);
    for (const event of ['change', 'compositionend', 'blur']) input.addEventListener(event, this.read);
    this.doc.body.append(input);
    return input;
  }

  private unmount(): void {
    clearInterval(this.poll);
    this.poll = undefined;
    const input = this.input;
    if (!input) return;
    input.removeEventListener('input', this.onInput);
    for (const event of ['change', 'compositionend', 'blur']) input.removeEventListener(event, this.read);
    input.remove();
    this.input = undefined;
  }

  open(text: string, session: XRSession | null): void {
    this.close();
    this.mount(text);
    this.focusedAt = -Infinity;
    this.seedText = text;
    this.imeStartedBlank = false;
    this.editedSeed = false;
    this.sawInputSinceFocus = false;
    this.session = session;
    this.session?.addEventListener('visibilitychange', this.read);
    this.doc.addEventListener('visibilitychange', this.read);
  }

  write(text: string): void {
    if (this.input) this.input.value = text;
    this.lastRead = text;
    this.seedText = text;
    this.imeStartedBlank = false;
    this.editedSeed = false;
    this.sawInputSinceFocus = false;
  }

  private sync(allowEmpty: boolean, type = ''): void {
    const input = this.input;
    if (!input?.isConnected) return;
    const raw = input.value;
    const attaching = performance.now() - this.focusedAt < 650;
    // Quest's IME sometimes clears the seeded DOM field as it attaches.
    if (!raw && this.seedText && attaching) {
      this.imeStartedBlank = !this.editedSeed;
      return;
    }
    if (!raw && !allowEmpty && !this.imeStartedBlank) return;
    if (this.seedText && !this.editedSeed && !this.sawInputSinceFocus && raw.length > 0 && raw.length <= 2 &&
        /^insert/.test(type) && !raw.startsWith(this.seedText.slice(0, raw.length))) this.imeStartedBlank = true;
    if (this.imeStartedBlank && raw.startsWith(this.seedText)) this.imeStartedBlank = false;
    let value = raw;
    if (this.imeStartedBlank) {
      const space = raw && !/\s$/.test(this.seedText) && !/^\s|^[.,!?;:]/.test(raw) ? ' ' : '';
      value = (this.seedText + space + raw).slice(0, DRAFT_LIMIT);
    } else if (raw !== this.seedText) this.editedSeed = true;
    if (this.lastRead === value) return;
    this.lastRead = value;
    this.onText(value);
  }

  private onInput = (event: Event): void => {
    const type = (event as InputEvent).inputType ?? '';
    this.sync(/^(delete|insertReplacementText|insertFromPaste|insertFromDrop)/.test(type), type);
    // Empty attach notifications are not an actual keystroke.
    if (this.input?.value || performance.now() - this.focusedAt >= 650) this.sawInputSinceFocus = true;
  };

  read = (): void => { this.sync(false); };

  focus(text = this.lastRead): boolean {
    if (!this.input?.isConnected || !this.enabled) return false;
    const session = this.session as (XRSession & { isSystemKeyboardSupported?: boolean }) | null;
    const input = this.mount(text);
    this.focusedAt = performance.now();
    this.seedText = text;
    this.imeStartedBlank = false;
    this.editedSeed = false;
    this.sawInputSinceFocus = false;
    input.focus({ preventScroll: true });
    input.setSelectionRange(text.length, text.length);
    if (this.doc.activeElement !== input) return false;
    this.poll = setInterval(this.read, 80);
    return session?.isSystemKeyboardSupported !== false;
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (this.input) this.input.disabled = !enabled;
  }

  blur(): void {
    this.read();
    this.input?.blur();
  }

  close(): void {
    this.blur();
    this.unmount();
    this.session?.removeEventListener('visibilitychange', this.read);
    this.session = null;
    this.doc.removeEventListener('visibilitychange', this.read);
  }
}
