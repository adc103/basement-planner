import { PALETTE, TEXT } from './palette.js';
import type { Plan } from '../core/plan.js';
import { UIKit, type UIKitMLAsset } from '@iwsdk/core';
import { artifactChips, artifactFixture } from '../core/chat-artifacts.js';
import type { Proposal } from '../core/proposal.js';
import type { SpatialSurface } from '../core/spatialUI.js';
import { chatBlocks, headsetText, reasoningSteps, type InlineRun, type ThinkingStep } from './chat-format.js';

// These classes only name chat parts so they can be found (the style is set inline). UIKit warns about a
// class missing from its global stylesheet once per element, flooding the console on every message, so
// they are registered as empty styles.
for (const name of [
  'chat-artifact', 'chat-artifact-chip', 'chat-artifact-preview', 'chat-artifact-status',
  'chat-assistant-bubble', 'chat-assistant-copy', 'chat-markdown-table', 'chat-photo-badge',
  'chat-thought-copy', 'chat-thought-dot', 'chat-thought-label', 'chat-thought-pill', 'chat-thought-step',
  'chat-thought-step-copy', 'chat-thought-toggle-label', 'chat-user-bubble', 'chat-user-copy',
])
  UIKit.StyleSheet[name] ??= {};

type Role = 'user' | 'assistant';
type StepRow = {
  root: UIKit.Container;
  label: UIKit.Text;
  detail: UIKit.Text;
  expanded: boolean;
  step: ThinkingStep;
  born?: number;
};
type Thought = {
  timeline: UIKit.Container;
  rows: StepRow[];
  stages: ThinkingStep[];
  lastFull: string;
  lastStage: string;
  activeTitle: string;
  section: UIKit.Container;
  pill: UIKit.Container;
  label: UIKit.Text;
  toggle: UIKit.Text;
  dot: UIKit.Container;
  body: UIKit.Text;
  expanded: boolean;
  full: string;
  excerpt: string;
  paintedLabel?: string;
  paintedText?: string;
  paintedExpanded?: boolean;
  stage: string;
  seconds: number;
  done: boolean;
};
type Artifact = {
  snapshot: Proposal;
  instance: Proposal;
  status: UIKit.Text;
  buttons: UIKit.Container;
  chips: UIKit.Container;
  materials?: Plan['materials'];
  applied: boolean;
};
type Message = {
  artifact?: Artifact;
  born?: number;
  role: Role;
  text: string;
  bubble: UIKit.Container;
  thought?: Thought;
};
type ChatActions = {
  replay: (text: string) => void;
  revise: (text: string) => void;
  preview: (snapshot: Proposal) => Proposal | undefined;
  copy: (snapshot: Proposal) => void;
};
const MESSAGE_LIMIT = 40;

export class WorkspaceChat {
  private readonly thread?: UIKit.Container;
  private readonly messages?: UIKit.Container;
  private readonly entries: Message[] = [];
  private scrollTo?: Message;
  private scrollFrames = 0;
  private scrollTarget = -1;
  private lastAutoScroll = -1;
  private lastUpdate = 0;
  private readonly opacityProps = { opacity: 1 };
  private serial = 0;
  private activeArtifact: Proposal | null = null;
  private appliedArtifact: Proposal | null = null;

  private messageSerial = 0;
  private thoughtSerial = 0;
  private pending?: Message;
  private scrollable = false;
  private earlier?: boolean;
  private later?: boolean;
  private readonly pulseProperties = { opacity: 1 };
  private readonly scrollA: [number, number] = [0, 0];
  private readonly scrollB: [number, number] = [0, 0];

  constructor(
    private readonly doc: UIKitMLAsset,
    private readonly onEdit?: (text: string) => void,
    private readonly actions?: ChatActions,
  ) {
    this.thread = doc.getElementById<UIKit.Container>('ai-thread') ?? undefined;
    this.messages = doc.getElementById<UIKit.Container>('ai-messages') ?? undefined;
  }

  beginAssistantTurn(): void {
    const entry = this.append('assistant', '');
    if (!entry) return;
    this.pending = entry;
    const id = `ai-thought-toggle-${++this.thoughtSerial}`;
    const section = new UIKit.Container({
      flexDirection: 'column',
      gap: 4,
      width: '100%',
      minWidth: 0,
      backgroundColor: PALETTE.raised,
      borderLeftWidth: 3,
      borderColor: PALETTE.accent,
      borderRadius: 9,
      padding: 8,
    });
    const pill = new UIKit.Container(
      {
        id,
        flexDirection: 'row',
        padding: 7,
        flexShrink: 0,
        width: '100%',
        minWidth: 0,
        minHeight: 32,
        gap: 8,
        alignItems: 'center',
        pointerEvents: 'auto',
        borderRadius: 7,
        backgroundColor: PALETTE.raised,
        cursor: 'pointer',
      },
      ['chat-thought-pill', 'pressable'],
    );
    pill.name = id;
    const label = new UIKit.Text(
      { text: 'Thinking 0s', flexGrow: 1, fontWeight: 600, fontSize: TEXT.small, pointerEvents: 'none', color: PALETTE.muted },
      ['chat-thought-label'],
    );
    const dot = new UIKit.Container(
      { width: 8, height: 8, flexShrink: 0, borderRadius: 4, backgroundColor: PALETTE.accent, pointerEvents: 'none' },
      ['chat-thought-dot'],
    );
    const body = new UIKit.Text(
      {
        text: '',
        width: '100%',
        minWidth: 0,
        flexShrink: 1,
        maxHeight: 110,
        overflow: 'hidden',
        color: PALETTE.muted,
        fontSize: TEXT.small,
        lineHeight: 1.2,
        whiteSpace: 'pre-line',
      },
      ['chat-thought-copy'],
    );
    const toggle = new UIKit.Text(
      { text: 'Hide', flexShrink: 0, fontSize: TEXT.small, color: PALETTE.muted, pointerEvents: 'none' },
      ['chat-thought-toggle-label'],
    );
    pill.add(label, dot, toggle);
    const timeline = new UIKit.Container({ width: '100%', flexDirection: 'column', gap: 4 });
    section.add(pill, timeline, body);
    entry.bubble.add(section);
    const thought: Thought = (entry.thought = {
      section,
      pill,
      label,
      toggle,
      dot,
      body,
      timeline,
      rows: [],
      stages: [],
      lastFull: '',
      lastStage: '',
      activeTitle: '',
      expanded: true,
      full: '',
      excerpt: '',
      stage: '',
      seconds: 0,
      done: false,
    });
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
    if (stage !== thought.lastStage) {
      if (thought.lastStage) {
        const previous = reasoningSteps(thought.full);
        if (previous.length) thought.stages.push(...previous);
        else thought.stages.push({ title: thought.lastStage, detail: thought.lastStage });
        thought.full = thought.excerpt = thought.lastFull = '';
      }
      thought.lastStage = stage;
      thought.activeTitle = stage;
      this.rebuildSteps(thought);
    }
    thought.stage = stage;
    thought.seconds = seconds;
    if (full !== undefined) {
      thought.full = headsetText(full);
      thought.excerpt = headsetText(preview ?? full);
      if (thought.full !== thought.lastFull) {
        thought.lastFull = thought.full;
        const steps = reasoningSteps(thought.excerpt);
        thought.activeTitle = steps.at(-1)?.title || stage;
        this.rebuildSteps(thought);
      }
    }
    this.paintThought(thought);
  }

  finishAssistantTurn(text: string, elapsedSec: number, proposal?: Proposal, materials?: Plan['materials']): void {
    const entry = this.pending ?? this.append('assistant', '');
    this.pending = undefined;
    if (!entry) return;
    const thought = entry.thought;
    if (thought) {
      thought.done = true;
      this.rebuildSteps(thought);
      thought.seconds = elapsedSec;
      for (const row of thought.rows) {
        row.born = undefined;
        row.root.setProperties({ opacity: 1 });
      }
      thought.expanded = false;
      thought.dot.setProperties({ display: 'none' });
      thought.section.setProperties({ padding: 5, gap: 3 });
      thought.pill.setProperties({ minHeight: 30, padding: 5 });
      thought.body.setProperties({ maxHeight: undefined, overflow: 'visible' });
      this.paintThought(thought);
      if (!thought.full && !thought.stages.length && elapsedSec < 1) thought.section.setProperties({ display: 'none' });
    }
    entry.text = text;
    this.addCopy(entry.bubble, false, text);
    this.addReplyActions(entry, !!proposal);
    if (proposal) this.addArtifact(entry, proposal, materials);
    this.scrollTo = entry;
    this.scrollTarget = -1;
    this.scrollFrames = 2;
  }

  popPendingTurn(user: Message | undefined): void {
    if (this.pending && this.entries.at(-1) === this.pending) this.remove(this.entries.pop()!);
    this.pending = undefined;
    this.popLastUser(user);
  }

  private paintThought(thought: Thought): void {
    const steps = Math.max(1, thought.rows.length);
    const stage = thought.activeTitle || thought.stage || 'Thinking';
    const label = thought.done
      ? `Thought for ${Math.max(1, Math.round(thought.seconds))}s (${steps} ${steps === 1 ? 'step' : 'steps'})`
      : `${stage.replace(/\.{3}$/, '')} ${Math.max(0, Math.floor(thought.seconds))}s`;
    if (thought.expanded !== thought.paintedExpanded) {
      thought.toggle.setProperties({ text: thought.expanded ? 'Hide' : 'Show' });
    }
    const text = (thought.done ? thought.full : thought.excerpt) || thought.stage || 'Preparing your request';
    if (label !== thought.paintedLabel) {
      thought.label.setProperties({ text: label });
      thought.paintedLabel = label;
    }
    if (text !== thought.paintedText || thought.expanded !== thought.paintedExpanded) {
      thought.body.setProperties({ display: thought.expanded && !thought.done ? 'flex' : 'none', text });
      thought.paintedText = text;
      thought.paintedExpanded = thought.expanded;
      thought.timeline.setProperties({ display: thought.expanded ? 'flex' : 'none' });
      for (let i = 0; i < thought.rows.length; i++) {
        const row = thought.rows[i];
        row.root.setProperties({ display: thought.done || i < thought.rows.length - 1 ? 'flex' : 'none' });
      }
    }
  }

  private rebuildSteps(thought: Thought): void {
    const current = reasoningSteps(thought.full);
    const steps = [
      ...thought.stages,
      ...(current.length
        ? current
        : thought.lastStage
          ? [{ title: thought.lastStage, detail: thought.lastStage }]
          : []),
    ];
    for (let i = 0; i < steps.length; i++) {
      const step = steps[i];
      let row = thought.rows[i];
      if (!row) {
        const root = new UIKit.Container({
          width: '100%',
          flexDirection: 'column',
          gap: 3,
          padding: 4,
          borderLeftWidth: 1,
          borderColor: PALETTE.accent,
          opacity: 0,
        });
        const id = 'ai-thought-step-' + ++this.serial,
          header = new UIKit.Container({ id, pointerEvents: 'auto', cursor: 'pointer', width: '100%', padding: 4 }, [
            'chat-thought-step',
            'pressable',
          ]);
        header.name = id;
        header.setProperties({ pointerEvents: 'auto' });
        const label = new UIKit.Text({ text: '', fontSize: TEXT.small, color: PALETTE.muted, pointerEvents: 'none' });
        const detail = new UIKit.Text(
          { text: '', fontSize: TEXT.small, color: PALETTE.muted, width: '100%', display: 'none', whiteSpace: 'pre-line' },
          ['chat-thought-step-copy'],
        );
        row = { root, label, detail, step, expanded: false, born: this.lastUpdate || performance.now() };
        const owned = row;
        header.add(label);
        root.add(header, detail);
        thought.timeline.add(root);
        thought.rows.push(row);
        header.addEventListener('click', () => {
          owned.expanded = !owned.expanded;
          owned.detail.setProperties({ display: owned.expanded ? 'flex' : 'none' });
          owned.label.setProperties({ text: owned.step.title + (owned.expanded ? ' (Hide)' : ' (Show)') });
        });
      }
      row.step = step;
      row.label.setProperties({ text: step.title + (row.expanded ? ' (Hide)' : ' (Show)') });
      row.detail.setProperties({ text: step.detail });
      row.root.setProperties({ display: thought.done || i < steps.length - 1 ? 'flex' : 'none' });
    }
    while (thought.rows.length > steps.length) {
      const row = thought.rows.pop()!;
      row.root.removeFromParent();
      this.disposeComponent(row.root);
    }
  }

  private button(id: string, text: string, action: () => void): { button: UIKit.Container; label: UIKit.Text } {
    const button = new UIKit.Container(
      {
        id,
        pointerEvents: 'auto',
        cursor: 'pointer',
        paddingY: 7,
        paddingX: 14,
        borderRadius: 20,
        alignSelf: 'flex-start',
        backgroundColor: PALETTE.button,
        flexShrink: 0,
      },
      id.startsWith('ai-artifact-preview-') ? ['chat-artifact-preview', 'pressable'] : ['pressable'],
    );
    button.name = id;
    const label = new UIKit.Text({ text, fontSize: TEXT.body, color: PALETTE.ink, pointerEvents: 'none' });
    button.add(label);
    button.addEventListener('click', action);
    return { button, label };
  }
  private addReplyActions(entry: Message, hasProposal = false): void {
    if (!this.actions) return;
    const serial = ++this.serial;
    const row = new UIKit.Container({ flexDirection: 'row', gap: 6 });
    row.add(this.button('ai-replay-' + serial, 'Read aloud', () => this.actions?.replay(entry.text)).button);
    if (hasProposal)
      row.add(this.button('ai-revise-' + serial, 'Ask for changes', () => this.actions?.revise(entry.text)).button);
    entry.bubble.add(row);
  }
  addSurfaceCard(surface: SpatialSurface, reopen: () => void): void {
    const entry = this.entries.at(-1);
    if (!entry || entry.role !== 'assistant') return;
    const card = new UIKit.Container({
      width: '100%',
      flexDirection: 'column',
      gap: 6,
      padding: 12,
      borderRadius: 14,
      borderWidth: 1,
      borderColor: PALETTE.accent,
      backgroundColor: PALETTE.raised,
    });
    card.add(
      new UIKit.Text({ text: surface.title, fontSize: TEXT.title, fontWeight: 700, color: PALETTE.ink }),
      new UIKit.Text({
        text: 'Choices to try in your room',
        fontSize: TEXT.small,
        color: PALETTE.muted,
      }),
    );
    card.add(this.button('ai-surface-reopen-' + ++this.serial, 'Open the choices', reopen).button);
    entry.bubble.add(card);
    this.scrollTo = entry;
    this.scrollTarget = -1;
    this.scrollFrames = 2;
  }
  private addArtifact(entry: Message, proposal: Proposal, materials?: Plan['materials']): void {
    if (!this.actions) return;
    const snapshot = structuredClone(proposal),
      serial = ++this.serial,
      card = new UIKit.Container(
        {
          width: '100%',
          flexDirection: 'column',
          gap: 6,
          padding: 12,
          borderRadius: 14,
          borderWidth: 1,
          borderColor: PALETTE.accent,
          backgroundColor: PALETTE.raised,
        },
        ['chat-artifact'],
      );
    const current = proposal === this.activeArtifact;
    const applied = proposal === this.appliedArtifact;
    const status = new UIKit.Text(
      { text: current ? 'Showing in your room' : applied ? 'Applied' : 'Saved in chat', color: PALETTE.accent, fontSize: TEXT.small },
      ['chat-artifact-status'],
    );
    card.add(new UIKit.Text({ text: snapshot.summary, fontSize: TEXT.title, fontWeight: 700, color: PALETTE.ink }), status);
    const chips = new UIKit.Container({ flexDirection: 'row', flexWrap: 'wrap', gap: 4 });
    for (const chip of artifactChips(snapshot, materials))
      chips.add(
        new UIKit.Text(
          {
            text: headsetText(chip),
            fontSize: TEXT.small,
            backgroundColor: PALETTE.button,
            borderRadius: 5,
            padding: 5,
            color: PALETTE.ink,
          },
          ['chat-artifact-chip'],
        ),
      );
    card.add(chips);
    const buttons = new UIKit.Container({
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 6,
      display: current ? 'none' : 'flex',
    });
    const preview = this.button('ai-artifact-preview-' + serial, 'Preview in room', () => {
      const instance = this.actions?.preview(artifact.snapshot);
      if (instance) {
        artifact.instance = instance;
        this.activeArtifact = null;
      }
    });
    buttons.add(preview.button);
    if (artifactFixture(snapshot))
      buttons.add(
        this.button('ai-artifact-copy-' + serial, 'Place copy', () => this.actions?.copy(artifact.snapshot)).button,
      );
    const artifact: Artifact = { snapshot, instance: proposal, status, buttons, chips, materials, applied };
    entry.artifact = artifact;
    card.add(buttons);
    entry.bubble.add(card);
  }

  syncArtifacts(active: Proposal | null, applied: Proposal | null, selection: Proposal | null = null): void {
    if (active === this.activeArtifact && applied === this.appliedArtifact) return;
    this.activeArtifact = active;
    this.appliedArtifact = applied;
    for (const entry of this.entries) {
      const artifact = entry.artifact;
      if (!artifact) continue;
      const current = artifact.instance === active;
      if (artifact.instance === applied && applied) {
        artifact.applied = true;
        const keptProposal = selection ?? applied;
        artifact.snapshot = structuredClone(keptProposal);
        for (const child of [...artifact.chips.children]) {
          child.removeFromParent();
          if (child instanceof UIKit.Component) this.disposeComponent(child);
        }
        for (const chip of artifactChips(keptProposal, artifact.materials))
          artifact.chips.add(
            new UIKit.Text(
              {
                text: headsetText(chip),
                fontSize: TEXT.small,
                backgroundColor: PALETTE.button,
                borderRadius: 5,
                padding: 5,
                color: PALETTE.ink,
              },
              ['chat-artifact-chip'],
            ),
          );
      }
      const total = artifact.instance.changes.length,
        kept = artifact.snapshot.changes.length;
      artifact.status.setProperties({
        text: current
          ? 'Showing in your room'
          : artifact.applied
            ? kept < total
              ? 'Applied ' + kept + ' of ' + total
              : 'Applied'
            : 'Saved in chat',
      });
      artifact.buttons.setProperties({ display: current ? 'none' : 'flex' });
    }
  }

  get hasMessages(): boolean {
    return this.entries.length > 0;
  }

  append(role: Role, text: string, photoCount = 0, fileCount = 0): Message | undefined {
    if (!this.messages) return;
    const user = role === 'user';
    const editId = user && this.onEdit ? `ai-edit-message-${++this.messageSerial}` : undefined;
    const bubble = new UIKit.Container(
      {
        flexDirection: 'column',
        flexShrink: 0,
        alignSelf: user ? 'flex-end' : 'stretch',
        width: user ? '78%' : '100%',
        maxWidth: '100%',
        minWidth: 0,
        gap: 5,
        borderRadius: 14,
        paddingTop: 9,
        paddingBottom: 9,
        paddingLeft: 11,
        paddingRight: 11,
        backgroundColor: user ? PALETTE.raised : PALETTE.inset,
        opacity: 0,
      },
      [user ? 'chat-user-bubble' : 'chat-assistant-bubble'],
    );
    const header = new UIKit.Container({ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' });
    header.add(
      new UIKit.Text({
        text: user ? 'You' : 'AI',
        fontSize: TEXT.small,
        fontWeight: 700,
        color: PALETTE.muted,
      }),
    );
    if (editId) {
      const edit = new UIKit.Text(
        { id: editId, text: 'Edit', fontSize: TEXT.small, color: PALETTE.muted, paddingX: 8, paddingY: 4, borderRadius: 5 },
        ['pressable'],
      );
      edit.name = editId;
      edit.addEventListener('click', () => this.onEdit?.(text));
      header.add(edit);
    }
    bubble.add(header);
    if (text) this.addCopy(bubble, user, text);
    if (user && photoCount > 0) {
      bubble.add(
        new UIKit.Text(
          {
            text: photoCount + (photoCount === 1 ? ' photo' : ' photos'),
            color: PALETTE.ink,
            fontSize: TEXT.small,
            fontWeight: 600,
            alignSelf: 'flex-start',
            backgroundColor: PALETTE.button,
            borderRadius: 6,
            padding: 5,
          },
          ['chat-photo-badge'],
        ),
      );
    }
    if (user && fileCount > 0)
      bubble.add(
        new UIKit.Text({
          text: fileCount + (fileCount === 1 ? ' file' : ' files'),
          color: PALETTE.ink,
          fontSize: TEXT.small,
          backgroundColor: PALETTE.button,
          padding: 5,
          borderRadius: 6,
          alignSelf: 'flex-start',
        }),
      );
    this.doc.getElementById('ai-empty')?.setProperties({ display: 'none' });
    this.messages.add(bubble);
    const entry: Message = { role, text, bubble, born: this.lastUpdate || performance.now() };
    if (!user && text) this.addReplyActions(entry);
    this.entries.push(entry);
    if (this.entries.length > MESSAGE_LIMIT) this.remove(this.entries.shift()!);
    this.scrollTo = entry;
    this.scrollTarget = -1;
    this.scrollFrames = 2;
    return entry;
  }

  private addCopy(bubble: UIKit.Container, user: boolean, text: string): void {
    const blocks = user ? [{ kind: 'text' as const, text: headsetText(text) }] : chatBlocks(text);
    for (const block of blocks) {
      if ('rows' in block && block.rows) {
        const table = new UIKit.Container(
          { width: '100%', flexDirection: 'column', borderWidth: 1, borderColor: PALETTE.line, borderRadius: 6 },
          ['chat-markdown-table'],
        );
        let n = 0;
        for (const fields of block.rows) {
          const row = new UIKit.Container({
            width: '100%',
            flexDirection: 'row',
            backgroundColor: n === 0 ? PALETTE.raised : n % 2 ? PALETTE.raised : PALETTE.inset,
          });
          for (const field of fields) {
            const cell = new UIKit.Container({
              flexBasis: 0,
              flexGrow: 1,
              minWidth: 0,
              padding: 6,
              borderWidth: 1,
              borderColor: PALETTE.line,
              flexDirection: 'row',
              flexWrap: 'wrap',
            });
            this.addRuns(cell, field, n === 0);
            row.add(cell);
          }
          table.add(row);
          n++;
        }
        bubble.add(table);
        continue;
      }
      if (('runs' in block && block.runs) || block.kind === 'quote' || block.kind === 'list') {
        const row = new UIKit.Container({
          width: '100%',
          minWidth: 0,
          flexDirection: 'row',
          flexWrap: 'wrap',
          padding: 3,
          ...(block.kind === 'quote'
            ? { borderLeftWidth: 3, borderColor: PALETTE.accent, backgroundColor: PALETTE.raised, padding: 8, borderRadius: 6 }
            : {}),
        });
        const list = block.kind === 'list' && 'marker' in block && block.marker;
        const target = list
          ? new UIKit.Container({ flexGrow: 1, flexBasis: 0, minWidth: 0, flexDirection: 'row', flexWrap: 'wrap' })
          : row;
        if (list) {
          row.setProperties({ flexWrap: 'no-wrap', alignItems: 'flex-start', paddingLeft: 10, gap: 5 });
          row.add(
            list === '-'
              ? new UIKit.Container({
                  width: 5,
                  height: 5,
                  borderRadius: 3,
                  backgroundColor: PALETTE.ink,
                  marginTop: 9,
                  flexShrink: 0,
                })
              : new UIKit.Text({ text: list, fontSize: TEXT.body, color: PALETTE.ink, flexShrink: 0 }),
            target,
          );
        }
        this.addRuns(
          target,
          'runs' in block && block.runs
            ? block.runs
            : [{ kind: 'plain', text: list ? block.text.slice(list.length + 1) : block.text }],
          block.kind === 'heading',
          block.kind === 'heading' ? 21 : 17,
        );
        bubble.add(row);
        continue;
      }
      const copy = new UIKit.Text(
        {
          text: block.text,
          width: '100%',
          minWidth: 0,
          flexShrink: 1,
          color: PALETTE.ink,
          fontSize: block.kind === 'heading' ? ('level' in block && block.level && block.level >= 3 ? 19 : 21) : 18,
          fontWeight: block.kind === 'heading' ? 700 : 400,
          lineHeight: 1.3,
          whiteSpace: block.kind === 'code' ? 'pre-line' : 'normal',
          paddingLeft: 0,
          marginTop: block.kind === 'heading' ? 5 : 0,
          marginBottom: block.kind === 'heading' ? 3 : 0,
          ...(block.kind === 'code' ? { backgroundColor: PALETTE.inset, paddingLeft: 5 } : {}),
        },
        [user ? 'chat-user-copy' : 'chat-assistant-copy'],
      );
      bubble.add(copy);
    }
  }

  private addRuns(parent: UIKit.Container, runs: InlineRun[], bold = false, fontSize = 17): void {
    for (const run of runs)
      parent.add(
        new UIKit.Text(
          {
            text: run.text,
            fontSize,
            fontWeight: bold || run.kind === 'bold' ? 700 : 400,
            color: PALETTE.ink,
            flexShrink: 1,
            minWidth: 0,
            ...(run.kind === 'spec'
              ? { backgroundColor: PALETTE.inset, borderRadius: 4, paddingLeft: 4, paddingRight: 4 }
              : {}),
          },
          ['chat-assistant-copy'],
        ),
      );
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
    this.scrollTarget = -1;
    if (this.thread) this.thread.scrollPosition.value = [0, 0];
    this.doc.getElementById('ai-empty')?.setProperties({ display: 'flex' });
  }

  private remove(entry: Message): void {
    entry.bubble.removeFromParent();
    this.disposeComponent(entry.bubble);
  }

  private disposeComponent(component: UIKit.Component<any>): void {
    for (const child of [...component.children]) if (child instanceof UIKit.Component) this.disposeComponent(child);
    component.dispose();
  }

  scroll(direction: -1 | 1): void {
    if (!this.thread) return;
    this.scrollTo = undefined;
    this.scrollTarget = -1;
    const y = this.thread.scrollPosition.peek()[1];
    const height = this.thread.size.peek()?.[1] ?? 310;
    const max = this.thread.maxScrollPosition.peek()[1] ?? 0;
    this.thread.scrollPosition.value = [0, Math.max(0, Math.min(max, y + direction * height * 0.8))];
  }

  private setScroll(y: number): void {
    if (!this.thread) return;
    const current = this.thread.scrollPosition.peek(),
      buffer = current === this.scrollA ? this.scrollB : this.scrollA;
    buffer[0] = 0;
    buffer[1] = y;
    this.thread.scrollPosition.value = buffer;
  }

  update(now = performance.now()): void {
    const dt = this.lastUpdate ? Math.max(0, Math.min(100, now - this.lastUpdate)) : 0;
    this.lastUpdate = now;
    for (const entry of this.entries)
      if (entry.born !== undefined) {
        this.opacityProps.opacity = Math.min(1, Math.max(0, (now - entry.born) / 150));
        entry.bubble.setProperties(this.opacityProps);
        if (this.opacityProps.opacity >= 1) entry.born = undefined;
      }
    const thought = this.pending?.thought;
    if (thought)
      for (const row of thought.rows)
        if (row.born !== undefined) {
          this.opacityProps.opacity = Math.min(1, Math.max(0, (now - row.born) / 150));
          row.root.setProperties(this.opacityProps);
          if (this.opacityProps.opacity >= 1) row.born = undefined;
        }
    if (thought && !thought.done) {
      this.pulseProperties.opacity = 0.62 + 0.38 * Math.sin((now * Math.PI) / 700);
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
        this.scrollTarget = Math.max(0, max - top);
        this.lastAutoScroll = this.thread.scrollPosition.peek()[1];
        this.scrollTo = undefined;
      }
    }
    // Collapsing a thought (or removing a pending message) can shrink the
    // scroll range. Clamp the old offset once the new Yoga layout is available.
    if (this.scrollTarget >= 0 && Math.abs(this.thread.scrollPosition.peek()[1] - this.lastAutoScroll) > 2)
      this.scrollTarget = -1;
    if (this.scrollTarget >= 0) {
      const y = this.thread.scrollPosition.peek()[1],
        target = Math.min(max, this.scrollTarget),
        next = y + (target - y) * (dt ? 1 - Math.exp(-dt / 65) : 1);
      if (Math.abs(target - next) < 0.5) {
        this.setScroll(target);
        this.scrollTarget = -1;
      } else {
        this.setScroll(next);
        this.lastAutoScroll = next;
      }
    }
    const current = this.thread.scrollPosition.peek();
    const y = Math.max(0, Math.min(max, current[1]));
    if (current[0] !== 0 || current[1] !== y) this.setScroll(y);
    if (this.scrollable !== (max > 1)) {
      this.scrollable = max > 1;
      this.doc.getElementById('ai-scroll-actions')?.setProperties({ display: this.scrollable ? 'flex' : 'none' });
    }
    const earlier = y > 1;
    const later = y < max - 1;
    if (earlier !== this.earlier)
      this.doc.getElementById('ai-earlier')?.setProperties({ disabled: !(this.earlier = earlier) });
    if (later !== this.later) this.doc.getElementById('ai-later')?.setProperties({ disabled: !(this.later = later) });
  }
}
