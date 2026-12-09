import { afterEach, describe, expect, it, vi } from 'vitest';
import { WorkspaceInput } from '../src/ui/workspace-input';

function setup(supported?: boolean) {
  class Input extends EventTarget {
    style = {};
    value = '';
    defaultValue = '';
    selectionStart = 0;
    selectionEnd = 0;
    disabled = false;
    setSelectionRange(start: number, end: number) { this.selectionStart = start; this.selectionEnd = end; }
    isConnected = false;
    ownerDocument = document;
    setAttribute() {}
    focus() { document.activeElement = this; }
    blur() { document.activeElement = null; this.dispatchEvent(new Event('blur')); }
    remove() { this.isConnected = false; }
  }
  const document = Object.assign(new EventTarget(), {
    activeElement: null as Input | null,
    createElement: () => new Input(),
    body: { append: (input: Input) => { native = input; input.isConnected = true; } },
  });
  let native: Input;
  const changed = vi.fn();
  const session = Object.assign(new EventTarget(), { isSystemKeyboardSupported: supported });
  const composer = new WorkspaceInput(document as unknown as Document, changed);
  composer.open('Existing text', session as unknown as XRSession);
  return { composer, native: native!, session, changed };
}

afterEach(() => vi.useRealTimers());

describe('Ask AI keyboard input', () => {
  it('syncs native typing and dictation without key events or an XR frame', () => {
    vi.useFakeTimers();
    const { composer, native, session, changed } = setup(true);
    expect(composer.focus()).toBe(true);
    session.dispatchEvent(new Event('visibilitychange'));
    native.value = 'Type while XR is paused';
    vi.advanceTimersByTime(100);
    expect(changed).toHaveBeenLastCalledWith('Type while XR is paused');
    native.blur();
    native.value = 'Final dictation after dismissal';
    session.dispatchEvent(new Event('visibilitychange'));
    expect(changed).toHaveBeenLastCalledWith('Final dictation after dismissal');
    expect(changed).toHaveBeenCalledTimes(2);
    composer.close();
    expect(native.isConnected).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('reopens the native editor with the complete current draft and caret, even if the keyboard left it focused', () => {
    const { composer, native, changed } = setup(true);
    composer.focus('Original');
    native.value = 'Original with more text';
    native.dispatchEvent(new Event('input'));
    // Quest may clear its native target when dismissing/re-opening the OS editor.
    native.value = '';
    composer.focus('Original with more text');
    expect(native.defaultValue).toBe('Original with more text');
    expect(native.value).toBe('Original with more text');
    expect(native.selectionStart).toBe(native.value.length);
    expect(native.selectionEnd).toBe(native.value.length);
    expect(native.ownerDocument.activeElement).toBe(native);
    native.value += '!';
    native.dispatchEvent(new Event('input'));
    expect(changed).toHaveBeenLastCalledWith('Original with more text!');
    composer.close();
  });

  it('keeps native focus for physical keyboards when the OS keyboard feature is absent', () => {
    const { composer, native, changed } = setup(false);
    expect(composer.focus()).toBe(false);
    expect(native.ownerDocument.activeElement).toBe(native);
    expect(native.value).toBe('Existing text');
    native.value += ' !';
    native.dispatchEvent(new Event('input'));
    expect(native.value).toBe('Existing text !');
    expect(changed).toHaveBeenLastCalledWith('Existing text !');
    composer.close();
  });
});
