import { expect,it,vi } from 'vitest';
import { DraftEditor,WorkspaceKeyboard } from '../src/ui/workspace-keyboard';
it('preserves draft, edits at cursor, shifts, clears and handles physical keys without DOM',()=>{
  const change=vi.fn(),e=new DraftEditor(change);
  e.active=true;e.write('Existing draft');
  e.key('End');e.key(' ');e.virtual('m');e.virtual('o');e.virtual('r');e.virtual('e');
  expect(e.text).toBe('Existing draft more');
  e.key('ArrowLeft');e.key('Backspace');expect(e.text).toBe('Existing draft moe');
  e.virtual('r');expect(e.text).toBe('Existing draft more');
  e.key('Shift');e.virtual('a');expect(e.text).toBe('Existing draft morAe');
  e.key('Shift');e.virtual('1');expect(e.text).toBe('Existing draft morA!e');
  e.active=false;e.key('x');expect(e.text).toBe('Existing draft morA!e');
  e.active=true;e.write(e.text);e.key('End');
  expect(e.physical({key:'?',ctrlKey:false,altKey:false,metaKey:false,target:null})).toBe(true);
  expect(e.text.endsWith('e?')).toBe(true);
  e.key('Clear');expect(e.text).toBe('');expect(change).toHaveBeenLastCalledWith('');
});
it('keyboard reopen keeps draft and physical key listener is removed on dispose',()=>{
  const win=new EventTarget(),change=vi.fn(),send=vi.fn();
  const keyboard=new WorkspaceKeyboard(undefined,undefined,undefined,change,send,win as unknown as Window);
  keyboard.open('Draft');keyboard.focus('Draft');keyboard.blur();keyboard.focus('Draft');
  expect(keyboard.editor.text).toBe('Draft');expect(keyboard.isVisible).toBe(true);
  win.dispatchEvent(Object.assign(new Event('keydown'),{key:'x'}));
  expect(keyboard.editor.text).toBe('Draftx');
  keyboard.dispose();win.dispatchEvent(Object.assign(new Event('keydown'),{key:'y'}));
  expect(keyboard.editor.text).toBe('Draftx');
});
