import { UIKit, type UIKitMLAsset } from '@iwsdk/core';
import { chatBlocks, headsetText } from './chat-format.js';

type Role = 'user' | 'assistant';
type Message = { role: Role; text: string; bubble: UIKit.Container };
const MESSAGE_LIMIT = 40;

export class WorkspaceChat {
  private readonly thread?: UIKit.Container;
  private readonly messages?: UIKit.Container;
  private readonly entries: Message[] = [];
  private scrollTo?: Message;
  private scrollFrames = 0;
  private messageSerial = 0;
  private earlier?: boolean;
  private later?: boolean;

  constructor(private readonly doc: UIKitMLAsset, private readonly onEdit?: (text: string) => void) {
    this.thread = doc.getElementById<UIKit.Container>('ai-thread') ?? undefined;
    this.messages = doc.getElementById<UIKit.Container>('ai-messages') ?? undefined;
  }

  setThought(excerpt: string): void {
    this.doc.getElementById<UIKit.Text>('ai-thought')?.setProperties({
      display: excerpt ? 'flex' : 'none', text: excerpt ? 'Thinking: ' + headsetText(excerpt.slice(-220)).replace(/\s+/g, ' ') : '',
    });
  }

  get hasMessages(): boolean {
    return this.entries.length > 0;
  }

  append(role: Role, text: string): Message | undefined {
    if (!this.messages) return;
    const user = role === 'user';
    const editId = user && this.onEdit ? `ai-edit-message-${++this.messageSerial}` : undefined;
    const bubble = new UIKit.Container({
      ...(editId ? { id: editId } : {}),
      flexDirection: 'column', flexShrink: 0, alignSelf: user ? 'flex-end' : 'stretch',
      width: user ? '78%' : '100%', maxWidth: '100%', minWidth: 0, gap: 5, borderRadius: 10,
      paddingTop: 9, paddingBottom: 9, paddingLeft: 11, paddingRight: 11,
      backgroundColor: user ? '#41454b' : '#303236',
    }, [user ? 'chat-user-bubble' : 'chat-assistant-bubble']);
    if (editId) {
      bubble.name = editId;
      bubble.addEventListener('click', () => this.onEdit?.(text));
    }
    bubble.add(new UIKit.Text({
      text: user ? this.onEdit ? 'You | Tap to edit' : 'You' : 'Design assistant', fontSize: 14, fontWeight: 700, color: '#d0d2d5',
    }));
    const blocks = user ? [{ kind: 'text', text: headsetText(text) }] : chatBlocks(text);
    for (const block of blocks) {
      const copy = new UIKit.Text({
        text: block.text, width: '100%', minWidth: 0, flexShrink: 1, color: '#f4f4f5', fontSize: block.kind === 'heading' ? 21 : 18,
        fontWeight: block.kind === 'heading' ? 700 : 400, lineHeight: 1.3,
        whiteSpace: block.kind === 'code' ? 'pre-line' : 'normal',
        paddingLeft: block.kind === 'list' ? 5 : 0,
        ...(block.kind === 'code' ? { backgroundColor: '#111e21', paddingLeft: 5 } : {}),
      }, [user ? 'chat-user-copy' : 'chat-assistant-copy']);
      bubble.add(copy);
    }
    this.doc.getElementById('ai-empty')?.setProperties({ display: 'none' });
    this.messages.add(bubble);
    const entry = { role, text, bubble };
    this.entries.push(entry);
    if (this.entries.length > MESSAGE_LIMIT) this.remove(this.entries.shift()!);
    this.scrollTo = entry;
    this.scrollFrames = 2;
    return entry;
  }

  popLastUser(pending: Message | undefined): void {
    const last = this.entries.at(-1);
    if (!last || last !== pending || last.role !== 'user') return;
    this.remove(this.entries.pop()!);
    this.scrollTo = this.entries.at(-1);
    this.scrollFrames = 2;
    if (!this.scrollTo) {
      if (this.thread) this.thread.scrollPosition.value = [0, 0];
      this.doc.getElementById('ai-empty')?.setProperties({ display: 'flex' });
    }
  }

  clear(): void {
    for (const entry of this.entries) this.remove(entry);
    this.entries.length = 0;
    this.scrollTo = undefined;
    if (this.thread) this.thread.scrollPosition.value = [0, 0];
    this.doc.getElementById('ai-empty')?.setProperties({ display: 'flex' });
  }

  private remove(entry: Message): void {
    entry.bubble.removeFromParent();
    for (const child of [...entry.bubble.children]) {
      if (child instanceof UIKit.Component) child.dispose();
    }
    entry.bubble.dispose();
  }

  scroll(direction: -1 | 1): void {
    if (!this.thread) return;
    this.scrollTo = undefined;
    const y = this.thread.scrollPosition.peek()[1];
    const height = this.thread.size.peek()?.[1] ?? 310;
    const max = this.thread.maxScrollPosition.peek()[1] ?? 0;
    this.thread.scrollPosition.value = [0, Math.max(0, Math.min(max, y + direction * height * 0.8))];
  }

  update(): void {
    if (!this.thread) return;
    const max = this.thread.maxScrollPosition.peek()[1] ?? 0;
    if (this.scrollTo && --this.scrollFrames <= 0) {
      const height = this.thread.size.peek()?.[1];
      const messageHeight = this.scrollTo.bubble.size.peek()?.[1];
      if (height && messageHeight) {
        // If this reply is tall, reveal its beginning so it can be read in order.
        const top = this.scrollTo.role === 'assistant' ? Math.max(0, messageHeight - height + 24) : 0;
        this.thread.scrollPosition.value = [0, Math.max(0, max - top)];
        this.scrollTo = undefined;
      }
    }
    const y = this.thread.scrollPosition.peek()[1];
    const earlier = y > 1;
    const later = y < max - 1;
    if (earlier !== this.earlier) this.doc.getElementById('ai-earlier')?.setProperties({ disabled: !(this.earlier = earlier) });
    if (later !== this.later) this.doc.getElementById('ai-later')?.setProperties({ disabled: !(this.later = later) });
  }
}
