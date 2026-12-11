import { UIKit, type UIKitMLAsset } from '@iwsdk/core';
import { chatBlocks, headsetText } from './chat-format.js';

type Role = 'user' | 'assistant';
type Thought = { section: UIKit.Container; pill: UIKit.Container; label: UIKit.Text; dot:UIKit.Container; body: UIKit.Text; expanded: boolean; full: string; excerpt: string; paintedLabel?: string; paintedText?: string; paintedExpanded?: boolean; stage: string; seconds: number; done: boolean };
type Message = { role: Role; text: string; bubble: UIKit.Container; thought?: Thought };
const MESSAGE_LIMIT = 40;

export class WorkspaceChat {
  private readonly thread?: UIKit.Container;
  private readonly messages?: UIKit.Container;
  private readonly entries: Message[] = [];
  private scrollTo?: Message;
  private scrollFrames = 0;
  private messageSerial = 0;
  private thoughtSerial = 0;
  private pending?: Message;
  private earlier?: boolean;
  private later?: boolean;
  private readonly pulseProperties={opacity:1};
  private readonly scrollA:[number,number]=[0,0];
  private readonly scrollB:[number,number]=[0,0];

  constructor(private readonly doc: UIKitMLAsset, private readonly onEdit?: (text: string) => void) {
    this.thread = doc.getElementById<UIKit.Container>('ai-thread') ?? undefined;
    this.messages = doc.getElementById<UIKit.Container>('ai-messages') ?? undefined;
  }

  beginAssistantTurn(): void {
    const entry = this.append('assistant', '');
    if (!entry) return;
    this.pending = entry;
    const id = `ai-thought-toggle-${++this.thoughtSerial}`;
    const section = new UIKit.Container({ flexDirection: 'column', gap: 4, width: '100%', minWidth: 0,
      backgroundColor:'#232a33',borderLeftWidth:3,borderColor:'#46e2bc',borderRadius:9,padding:8 });
    const pill = new UIKit.Container({ id, flexDirection: 'row', padding: 7, flexShrink: 0,
      width: '100%', minWidth: 0, minHeight: 32, gap:8, alignItems: 'center', pointerEvents: 'auto', borderRadius: 7, backgroundColor: '#232a33', cursor: 'pointer' }, ['chat-thought-pill']);
    pill.name = id;
    const label = new UIKit.Text({ text: 'Thinking... · 0s ▾', fontWeight:600, fontSize: 15, pointerEvents: 'none', color: '#d0d2d5' }, ['chat-thought-label']);
    const dot=new UIKit.Container({width:8,height:8,flexShrink:0,borderRadius:4,backgroundColor:'#46e2bc',pointerEvents:'none'},['chat-thought-dot']);
    const body = new UIKit.Text({ text: '', width: '100%', minWidth: 0, flexShrink: 1,maxHeight:110,overflow:'hidden',
      color: '#b8bbc0', fontSize: 15, lineHeight: 1.2, whiteSpace: 'pre-line' }, ['chat-thought-copy']);
    pill.add(label,dot);
    section.add(pill, body);
    entry.bubble.add(section);
    const thought: Thought = entry.thought = { section, pill, label, dot, body, expanded: true, full: '', excerpt: '', stage: '', seconds: 0, done: false };
    pill.addEventListener('click', () => {
      thought.expanded = !thought.expanded;
      this.paintThought(thought);
      // The header keeps its hit area when expanded. Reveal the entire section
      // of the last response instead of leaving the new copy below the viewport.
      if (entry === this.entries.at(-1)) {
        this.scrollTo = entry;
        this.scrollFrames = 2;
      }
    });
    this.paintThought(thought);
  }

  updateThought(stage: string, seconds: number, full?: string, preview?: string): void {
    const thought = this.pending?.thought;
    if (!thought) return;
    thought.stage = stage;
    thought.seconds = seconds;
    if (full !== undefined) { thought.full = headsetText(full); thought.excerpt = headsetText(preview ?? full); }
    this.paintThought(thought);
  }

  finishAssistantTurn(text: string, elapsedSec: number): void {
    const entry = this.pending;
    this.pending = undefined;
    if (!entry) { this.append('assistant', text); return; }
    const thought = entry.thought!;
    thought.done = true;
    thought.seconds = elapsedSec;
    thought.expanded = false;
    thought.dot.setProperties({display:'none'});
    thought.section.setProperties({padding:5,gap:3});
    thought.pill.setProperties({minHeight:30,padding:5});
    thought.body.setProperties({maxHeight:undefined,overflow:'visible'});
    this.paintThought(thought);
    if (!thought.full && elapsedSec < 1) thought.section.setProperties({ display: 'none' });
    entry.text = text;
    this.addCopy(entry.bubble, false, text);
    this.scrollTo = entry;
    this.scrollFrames = 2;
  }

  popPendingTurn(user: Message | undefined): void {
    if (this.pending && this.entries.at(-1) === this.pending) this.remove(this.entries.pop()!);
    this.pending = undefined;
    this.popLastUser(user);
  }

  private paintThought(thought: Thought): void {
    const label = (thought.done ? `Thought for ${Math.max(1, Math.round(thought.seconds))}s` : `${thought.stage||'Thinking...'} · ${Math.max(0,Math.floor(thought.seconds))}s`) + (thought.expanded ? ' ▾' : ' ▸');
    const text = (thought.done ? thought.full : thought.excerpt) || thought.stage || 'Preparing your request';
    if (label !== thought.paintedLabel) {
      thought.label.setProperties({ text: label });
      thought.paintedLabel = label;
    }
    if (text !== thought.paintedText || thought.expanded !== thought.paintedExpanded) {
      thought.body.setProperties({ display: thought.expanded ? 'flex' : 'none', text });
      thought.paintedText = text;
      thought.paintedExpanded = thought.expanded;
    }
  }

  get hasMessages(): boolean {
    return this.entries.length > 0;
  }

  append(role: Role, text: string, photoCount = 0): Message | undefined {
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
    if (text) this.addCopy(bubble, user, text);
    if (user && photoCount > 0) {
      bubble.add(new UIKit.Text({ text: photoCount + (photoCount === 1 ? ' photo' : ' photos'),
        color: '#c3e6ff', fontSize: 14, fontWeight: 600, alignSelf: 'flex-start', backgroundColor: '#253f50',
        borderRadius: 6, padding: 5 }, ['chat-photo-badge']));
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

  private addCopy(bubble: UIKit.Container, user: boolean, text: string): void {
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
    this.pending = undefined;
    this.scrollTo = undefined;
    if (this.thread) this.thread.scrollPosition.value = [0, 0];
    this.doc.getElementById('ai-empty')?.setProperties({ display: 'flex' });
  }

  private remove(entry: Message): void {
    entry.bubble.removeFromParent();
    const dispose = (component: UIKit.Component<any>) => {
      for (const child of [...component.children]) if (child instanceof UIKit.Component) dispose(child);
      component.dispose();
    };
    dispose(entry.bubble);
  }

  scroll(direction: -1 | 1): void {
    if (!this.thread) return;
    this.scrollTo = undefined;
    const y = this.thread.scrollPosition.peek()[1];
    const height = this.thread.size.peek()?.[1] ?? 310;
    const max = this.thread.maxScrollPosition.peek()[1] ?? 0;
    this.thread.scrollPosition.value = [0, Math.max(0, Math.min(max, y + direction * height * 0.8))];
  }

  private setScroll(y:number):void{
    if(!this.thread)return;
    const current=this.thread.scrollPosition.peek(),buffer=current===this.scrollA?this.scrollB:this.scrollA;
    buffer[0]=0;buffer[1]=y;this.thread.scrollPosition.value=buffer;
  }

  update(now=performance.now()): void {
    const thought=this.pending?.thought;
    if(thought&&!thought.done){
      this.pulseProperties.opacity=.62+.38*Math.sin(now*Math.PI/700);
      thought.dot.setProperties(this.pulseProperties);
    }
    if (!this.thread) return;
    const max = this.thread.maxScrollPosition.peek()[1] ?? 0;
    if (this.scrollTo && --this.scrollFrames <= 0) {
      const height = this.thread.size.peek()?.[1];
      const messageHeight = this.scrollTo.bubble.size.peek()?.[1];
      if (height && messageHeight) {
        // If this reply is tall, reveal its beginning so it can be read in order.
        const top = this.scrollTo.role === 'assistant' ? Math.max(0, messageHeight - height + 40) : 0;
        this.setScroll(Math.max(0,max-top));
        this.scrollTo = undefined;
      }
    }
    // Collapsing a thought (or removing a pending message) can shrink the
    // scroll range. Clamp the old offset once the new Yoga layout is available.
    const current = this.thread.scrollPosition.peek();
    const y = Math.max(0, Math.min(max, current[1]));
    if (current[0] !== 0 || current[1] !== y) this.setScroll(y);
    const earlier = y > 1;
    const later = y < max - 1;
    if (earlier !== this.earlier) this.doc.getElementById('ai-earlier')?.setProperties({ disabled: !(this.earlier = earlier) });
    if (later !== this.later) this.doc.getElementById('ai-later')?.setProperties({ disabled: !(this.later = later) });
  }
}
