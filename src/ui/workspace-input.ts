const DRAFT_LIMIT = 500;

/** A fresh native editing target per keyboard session. XR may pause while editing. */
export class WorkspaceInput {
  private input?: HTMLInputElement;
  private session: XRSession | null = null;
  private poll?: ReturnType<typeof setInterval>;
  private lastRead = '';
  private enabled = true;

  constructor(private readonly doc: Document, private readonly onText: (value: string) => void) {}

  private mount(text: string): HTMLInputElement {
    this.unmount();
    const input = this.input = this.doc.createElement('input');
    input.type = 'text';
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
    this.session = session;
    this.session?.addEventListener('visibilitychange', this.read);
    this.doc.addEventListener('visibilitychange', this.read);
  }

  write(text: string): void {
    if (this.input) this.input.value = text;
    this.lastRead = text;
  }

  private sync(allowEmpty: boolean): void {
    const input = this.input;
    if (!input?.isConnected || this.lastRead === input.value) return;
    if (!input.value && !allowEmpty) return;
    this.lastRead = input.value;
    this.onText(this.lastRead);
  }

  private onInput = (event: Event): void => {
    const type = (event as InputEvent).inputType ?? '';
    this.sync(/^(delete|insertReplacementText|insertFromPaste|insertFromDrop)/.test(type));
  };

  read = (): void => { this.sync(false); };

  focus(text = this.lastRead): boolean {
    if (!this.input?.isConnected || !this.enabled) return false;
    const session = this.session as (XRSession & { isSystemKeyboardSupported?: boolean }) | null;
    const input = this.mount(text);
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
