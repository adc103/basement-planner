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
    setSelectionRange(start: number, end: number) { expect(document.activeElement).toBe(this); this.selectionStart = start; this.selectionEnd = end; }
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
  return { composer, get native() { return native!; }, session, changed };
}

afterEach(() => vi.useRealTimers());

describe('Ask AI keyboard input', () => {
  it('syncs native typing and dictation without key events or an XR frame', () => {
    vi.useFakeTimers();
    const fixture = setup(true);
    const { composer, session, changed } = fixture;
    expect(composer.focus()).toBe(true);
    const native = fixture.native;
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
    const fixture = setup(true);
    const { composer, changed } = fixture;
    const initial = fixture.native;
    composer.focus('Original');
    const old = fixture.native;
    expect(old).not.toBe(initial);
    expect(initial.isConnected).toBe(false);
    old.value = 'Original with more text';
    old.dispatchEvent(new Event('input'));
    // Quest may clear its native target when dismissing/re-opening the OS editor.
    old.value = '';
    composer.read();
    expect(changed).toHaveBeenLastCalledWith('Original with more text');
    composer.focus();
    const native = fixture.native;
    expect(native).not.toBe(old);
    expect(old.isConnected).toBe(false);
    expect(native.defaultValue).toBe('Original with more text');
    expect(native.value).toBe('Original with more text');
    expect(native.selectionStart).toBe(native.value.length);
    expect(native.selectionEnd).toBe(native.value.length);
    expect(native.ownerDocument.activeElement).toBe(native);
    native.value += '!';
    native.dispatchEvent(new Event('input'));
    expect(changed).toHaveBeenLastCalledWith('Original with more text!');
    // By this point the IME has attached; deliberate deletion is accepted.
    vi.spyOn(performance, 'now').mockReturnValue(performance.now() + 1000);
    native.value = '';
    native.dispatchEvent(Object.assign(new Event('input'), { inputType: 'deleteContentBackward' }));
    expect(changed).toHaveBeenLastCalledWith('');
    vi.restoreAllMocks();
    composer.write('Another draft');
    composer.write('');
    expect(native.value).toBe('');
    composer.close();
  });

  it('recovers a blank-attached Quest IME without losing the draft', () => {
    vi.useFakeTimers();
    const fixture = setup(true);
    fixture.composer.focus('Existing draft');
    vi.advanceTimersByTime(50);
    const native = fixture.native;
    native.value = '';
    native.dispatchEvent(Object.assign(new Event('input'),{inputType:'insertReplacementText'}));
    expect(fixture.changed).not.toHaveBeenCalled();
    for(const value of ['m','mo','mor','more']) {
      native.value = value;
      native.dispatchEvent(Object.assign(new Event('input'),{inputType:'insertText'}));
      vi.advanceTimersByTime(100);
    }
    expect(fixture.changed).toHaveBeenLastCalledWith('Existing draft more');
    fixture.composer.write('');
    expect(native.value).toBe('');
    fixture.composer.close();
  });

  it('keeps native focus for physical keyboards when the OS keyboard feature is absent', () => {
    const fixture = setup(false);
    const { composer, changed } = fixture;
    expect(composer.focus()).toBe(false);
    const native = fixture.native;
    expect(native.ownerDocument.activeElement).toBe(native);
    expect(native.value).toBe('Existing text');
    native.value += ' !';
    native.dispatchEvent(new Event('input'));
    expect(native.value).toBe('Existing text !');
    expect(changed).toHaveBeenLastCalledWith('Existing text !');
    composer.close();
  });
});

it('recovers a blank Quest IME even after a three-second typing pause', () => {
  vi.useFakeTimers();
  const fixture=setup(true);
  fixture.composer.focus('Existing draft');
  vi.advanceTimersByTime(3000);
  for (const value of ['m','mo','mor','more']) {
    fixture.native.value=value;
    fixture.native.dispatchEvent(Object.assign(new Event('input'),{inputType:'insertText'}));
  }
  expect(fixture.changed).toHaveBeenLastCalledWith('Existing draft more');
  fixture.composer.close();
});
