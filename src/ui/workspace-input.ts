/** A DOM input owned by the workspace. Quest can update its value during a
 * visible-blurred session and deliver the final text as the keyboard closes. */
export class WorkspaceInput {
  private readonly input: HTMLInputElement;
  private session: XRSession | null = null;

  constructor(doc: Document, private readonly onText: (value: string) => void) {
    const input = this.input = doc.createElement('input');
    input.type = 'text';
    input.inputMode = 'text';
    input.maxLength = 500;
    input.autocomplete = 'off';
    input.setAttribute('aria-label', 'Design request');
    Object.assign(input.style, {
      position: 'fixed', top: '8px', left: '8px', width: 'min(240px, 80vw)',
      height: '32px', opacity: '0', pointerEvents: 'none', fontSize: '16px',
    });
    for (const event of ['input', 'change', 'compositionend', 'blur']) input.addEventListener(event, this.read);
  }

  open(text: string, session: XRSession | null): void {
    this.write(text);
    this.input.ownerDocument.body.append(this.input);
    this.session = session;
    this.session?.addEventListener('visibilitychange', this.read);
  }

  write(text: string): void {
    if (this.input.value !== text) this.input.value = text;
  }

  read = (): void => {
    if (this.input.isConnected) this.onText(this.input.value);
  };

  focus(): void {
    this.input.focus({ preventScroll: true });
  }

  blur(): void {
    this.read();
    this.input.blur();
  }

  close(): void {
    this.blur();
    this.session?.removeEventListener('visibilitychange', this.read);
    this.session = null;
    this.input.remove();
  }
}
