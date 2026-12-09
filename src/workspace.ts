import { resolveFixtureModel } from './core/builtinModels.js';
import { isLiveAI, loadAIConfig, redactAISecrets } from './ai/config.js';
import { aiService, HISTORY_LIMIT, type AIProgress, type AITurn } from './ai/service.js';
import { captureService } from './capture/capture-service.js';
import { drawFrameMarks } from './capture/mark-frame.js';
import {
  BufferAttribute, BufferGeometry, createSystem, DoubleSide, Euler, Group, Mesh, MeshBasicMaterial, Pressed, Quaternion,
  Vector3, type Entity, type UIKit, type UIKitMLAsset,
} from '@iwsdk/core';
import { AppState, Tool } from './app-state-component.js';
import { layerShown } from './app/show-layers.js';
import { appContext } from './app/context.js';
import { planSpace, roomState } from './app/plan-space.js';
import { workspacePreferences } from './app/workspace-preferences.js';
import { worldToPlan } from './core/alignment.js';
import { pickDesignSurface, type Ray3 } from './core/pick.js';
import { pointMarkFromHit, type MarkPoint, type SpatialMark } from './core/marks.js';
import { faceAt, findRoomFaces } from './core/rooms.js';
import { INCH_M } from './core/units.js';
import { RightSelectTracker } from './input/right-select.js';
import { surfaceProbe } from './tools/surface-probe.js';
import { headsetText } from './ui/chat-format.js';
import { markStrokePositions } from './ui/mark-stroke.js';
import { setPanelActive } from './ui/panel-active.js';
import { WorkspaceChat } from './ui/workspace-chat.js';
import { WorkspaceInput } from './ui/workspace-input.js';
import { uiFocus } from './ui/ui-focus.js';

const PROGRESS: Record<AIProgress, string> = {
  prepare: 'Preparing your plan and context',
  waiting: 'Thinking...',
  checking: 'Checking proposed changes',
  repairing: 'Rechecking the proposed changes',
};
const KEY_LABELS = { apostrophe: "'", minus: '-', space: ' ', period: '.', comma: ',', question: '?', backspace: 'Backspace' } as const;
const KEY_CHARACTERS = 'abcdefghijklmnopqrstuvwxyz0123456789';

type PointMark = Extract<SpatialMark, { kind: 'point' }>;
type SurfaceHit = { p: Ray3['origin']; n: Ray3['dir'] };

export class WorkspaceSystem extends createSystem({
  app: { required: [AppState] },
  pressed: { required: [Pressed] },
}) {
  private panel?: Entity;
  private doc?: UIKitMLAsset;
  private readonly head = new Vector3();
  private readonly aim = new Vector3();
  private readonly orientation = new Quaternion();
  private readonly rayOrigin = new Vector3();
  private readonly rayDirection = new Vector3();
  private readonly rayRotation = new Quaternion();
  private readonly hit = { p: new Vector3(), n: new Vector3() };
  private readonly tracker = new RightSelectTracker();
  private readonly marks: SpatialMark[] = [];
  private readonly path: MarkPoint[] = [];
  private readonly overlay = new Group();
  private readonly material = new MeshBasicMaterial({ color: 0x46e2bc, side: DoubleSide });
  private readonly savedStrokes = new Mesh(new BufferGeometry(), this.material);
  private readonly activeStroke = new Mesh(new BufferGeometry(), this.material);
  private start: PointMark | null = null;
  private baseId = '';
  private serial = 0;
  private open = false;
  private readonly yaw = new Euler(0, 0, 0, 'YXZ');
  private cameraRequest: AbortController | null = null;
  private aiRequest: AbortController | null = null;
  private pendingMessage?: ReturnType<WorkspaceChat['append']>;
  private chat?: WorkspaceChat;
  private progress?: AIProgress;
  private startedAt = 0;
  private elapsed = -1;
  private readonly history: AITurn[] = [];
  private cameraFrame: Blob | null = null;
  private transcript = '';
  private promptInput?: WorkspaceInput;
  private keyboardOpen = false;
  private keyboardShift = false;
  private selectedKind = '';
  private selectedId = '';
  private paintedMarks = -1;
  private loadedDraft = '';
  private paintedCamera = false;

  init(): void {
    this.panel = this.world.getSceneEntity('workspace');
    this.doc = this.world.getSceneObject<UIKitMLAsset>('workspace');
    if (this.doc) this.chat = new WorkspaceChat(this.doc);
    setPanelActive(this.panel, false);
    this.overlay.name = 'AI spatial context';
    this.savedStrokes.name = 'AI saved marks';
    this.activeStroke.name = 'AI active mark';
    this.savedStrokes.visible = this.activeStroke.visible = false;
    this.overlay.add(this.savedStrokes, this.activeStroke);
    planSpace.add(this.overlay);
    const on = (id: string, handler: (app: Entity) => void) => {
      const target = this.doc?.getElementById(id);
      if (!target) return;
      target.name = id;
      const click = () => {
        const app = this.queries.app.entities.values().next().value;
        if (app) handler(app);
      };
      target.addEventListener('click', click);
      this.cleanupFuncs.push(() => target.removeEventListener('click', click));
    };
    on('ai-close', (app) => {
      this.cancelAIRequest();
      app.setValue(AppState, 'workspaceOpen', false);
      if (!appContext().session.review.activeProposal) app.setValue(AppState, 'tool', Tool.None);
    });
    on('ai-clear', () => {
      this.marks.pop();
      this.draw();
    });
    on('ai-demo', (app) => {
      if (!isLiveAI(loadAIConfig())) this.propose(app);
    });
    on('ai-new-chat', () => this.resetConversation());
    on('ai-earlier', () => this.chat?.scroll(-1));
    on('ai-later', () => this.chat?.scroll(1));
    on('ai-stop', () => {
      this.cancelAIRequest();
      this.say('Stopped. Edit your message or send it again.');
    });
    on('ai-look', () => {
      if (this.cameraFrame) {
        this.cameraFrame = null;
        this.say('Camera frame removed. Tap Camera to take another.');
      } else void this.look();
    });
    if (this.doc?.getElementById('ai-transcript')) {
      this.promptInput = new WorkspaceInput(document, (value) => this.updateTranscript(value));
      on('ai-transcript', () => this.setKeyboard(!this.promptInput?.focus()));
    }
    on('ai-keyboard-toggle', () => {
      if (!this.keyboardOpen) this.promptInput?.blur();
      this.setKeyboard(!this.keyboardOpen);
    });
    on('ai-key-shift', () => this.setShift(!this.keyboardShift));
    for (const char of KEY_CHARACTERS) on(`ai-key-${char}`, () => this.typeKey(char));
    for (const [key, char] of Object.entries(KEY_LABELS)) on(`ai-key-${key}`, () => this.typeKey(char));
    on('ai-send', (app) => { void this.send(app); });
    const xr = this.world.renderer.xr;
    const end = () => this.stopInput();
    xr.addEventListener('sessionend', end);
    this.cleanupFuncs.push(
      () => xr.removeEventListener('sessionend', end),
      appContext().session.onStartOver(() => this.resetConversation()),
    );
    this.cleanupFuncs.push(() => {
      this.stopInput();
      this.chat?.clear();
      this.overlay.removeFromParent();
      this.savedStrokes.geometry.dispose();
      this.activeStroke.geometry.dispose();
      this.material.dispose();
    });
  }

  update(): void {
    const app = this.queries.app.entities.values().next().value;
    if (!app) return;
    const { session } = appContext();
    const current = session.store.plan;
    if (session.review.activeProposal && !session.review.isCurrent(current)) {
      session.review.discard();
      this.draw();
      this.say('The plan changed. Create a fresh proposal.');
    }
    const xrSession = this.world.renderer.xr.getSession();
    // Native typing can temporarily blur or hide the immersive presentation.
    // Keep the native input and draft alive until the session really ends.
    const inXR = xrSession !== null;
    if (!inXR && (this.open || session.review.activeProposal || app.getValue(AppState, 'tool') === Tool.Workspace)) {
      session.review.discard();
      this.marks.length = 0;
      app.setValue(AppState, 'workspaceOpen', false);
      app.setValue(AppState, 'tool', Tool.None);
    }
    if (this.baseId !== current.createdAt) {
      if (this.baseId) this.resetConversation();
      this.baseId = current.createdAt;
      this.marks.length = 0;
      this.draw();
    }
    const show = inXR && !!app.getValue(AppState, 'workspaceOpen') && app.getValue(AppState, 'tool') === Tool.Workspace;
    if (show !== this.open) {
      this.open = show;
      setPanelActive(this.panel, show);
      if (show) {
        this.place();
        const draft = workspacePreferences().draft;
        if (draft !== this.loadedDraft) {
          this.loadedDraft = draft;
          this.updateTranscript(draft);
        }
        this.promptInput?.open(this.transcript, xrSession);
        this.say(session.review.activeProposal ? 'Preview ready on your wrist dock' : '');
        this.refreshChatControls(isLiveAI(loadAIConfig()));
        this.setText('ai-demo-label', session.review.activeProposal ? 'Try alternative' : 'Preview demo');
      } else {
        this.clearTrace();
        this.stopInput();
      }
    }
    this.overlay.visible = inXR && roomState.ready && (this.marks.length > 0 || this.start !== null);
    if (!show) return;
    // The Quest keyboard can change the native value while XR is blurred.
    this.promptInput?.read();
    if (!this.keyboardOpen) this.chat?.update();
    this.renderProgress();
    const kind = app.getValue(AppState, 'selectedKind') ?? '';
    const id = app.getValue(AppState, 'selectedId') ?? '';
    if (id !== this.selectedId || kind !== this.selectedKind || this.paintedMarks !== this.marks.length || this.paintedCamera !== !!this.cameraFrame) {
      this.selectedId = id;
      this.selectedKind = kind;
      this.paintedMarks = this.marks.length;
      this.paintedCamera = !!this.cameraFrame;
      const context: string[] = [];
      if (id && kind !== 'none') context.push('Selected ' + kind);
      if (this.marks.length) context.push(this.marks.length + (this.marks.length === 1 ? ' mark' : ' marks'));
      if (this.cameraFrame) context.push('Camera frame');
      this.setText('ai-context', context.join(' / ') || 'No scene context attached');
      this.doc?.getElementById('ai-clear')?.setProperties({ display: this.marks.length ? 'flex' : 'none' });
      this.setText('ai-look-label', this.cameraFrame ? 'Remove frame' : 'Camera');
    }
    if (roomState.ready && !session.review.activeProposal && !this.keyboardOpen) {
      const input = this.input.xr;
      const select = input.getSelectState('right');
      const hit = !uiFocus.onPanel && (select.start || select.active || select.end) ? this.markSurface(app) : null;
      const event = this.tracker.update(input, this.queries.pressed.entities.size, this.world.renderer.xr.getSession(), () => {
        this.path.length = 0;
        this.start = hit ? pointMarkFromHit(`mark-${++this.serial}`, appContext().transform, hit.p, hit.n) : null;
        if (this.start) {
          this.path.push([this.start.x, this.start.y, this.start.z]);
          this.drawTrace();
        }
      });
      if (this.start && hit && this.path.length < 96 && select.active) this.samplePath(hit);
      if (event) {
        if (this.start && !event.pressedUi && !uiFocus.onPanel) {
          if (hit && this.path.length < 96) this.samplePath(hit);
          const s = this.start;
          this.marks.push(this.path.length < 3 ? s : { id: s.id, surface: s.surface, kind: 'area', points: [...this.path], normal: s.normal! });
          this.draw();
        }
        this.clearTrace();
      }
    } else if (this.start) this.clearTrace();
  }

  private markSurface(app: Entity): SurfaceHit | null {
    const space = this.player.raySpaces.right;
    space.getWorldPosition(this.rayOrigin);
    space.getWorldQuaternion(this.rayRotation);
    this.rayDirection.set(0, 0, -1).applyQuaternion(this.rayRotation);
    const { session, transform } = appContext();
    const plan = session.store.plan;
    const boxes = layerShown(app, 'fixtures');
    const rects = layerShown(app, 'pictures');
    const soffits = layerShown(app, 'ceilings');
    const picked = pickDesignSurface(plan, transform, { origin: this.rayOrigin, dir: this.rayDirection }, layerShown(app, 'planWalls'),
      (f) => f.shape === 'rect' ? rects && (boxes || !f.assetId || !resolveFixtureModel(plan.models, f.assetId))
        : f.shape === 'box' && (f.category === 'soffit' ? soffits : boxes));
    if (!picked) return surfaceProbe.hit ? surfaceProbe : null;
    this.hit.p.copy(this.rayOrigin).addScaledVector(this.rayDirection, picked.distance);
    this.hit.n.copy(picked.normal);
    return this.hit;
  }

  private samplePath(hit: SurfaceHit): void {
    const p = worldToPlan(appContext().transform, hit.p);
    const z = hit.p.y / INCH_M;
    const last = this.path.at(-1)!;
    if (Math.hypot(last[0] - p.x, last[1] - p.y, last[2] - z) < 2) return;
    const s = this.start!;
    const n = s.normal!;
    const off = (p.x - s.x) * n[0] + (p.y - s.y) * n[1] + (z - s.z) * n[2];
    if (Math.abs(off) < 3) {
      this.path.push([p.x - off * n[0], p.y - off * n[1], z - off * n[2]]);
      this.drawTrace();
    }
  }

  private draw(): void {
    this.setStroke(this.savedStrokes, markStrokePositions(this.marks));
  }

  private drawTrace(): void {
    this.setStroke(this.activeStroke, markStrokePositions([], this.path, this.start?.normal));
  }

  private clearTrace(): void {
    if (!this.start) return;
    this.start = null;
    this.path.length = 0;
    this.activeStroke.visible = false;
  }

  private setStroke(mesh: Mesh<BufferGeometry, MeshBasicMaterial>, positions: Float32Array): void {
    mesh.geometry.dispose();
    mesh.geometry = new BufferGeometry().setAttribute('position', new BufferAttribute(positions, 3));
    mesh.visible = positions.length > 0;
  }

  private propose(app: Entity): void {
    const { store, review } = appContext().session;
    const plan = store.plan;
    const id = app.getValue(AppState, 'selectedId');
    const marked = this.marks.at(-1);
    const faces = findRoomFaces(plan);
    const p = marked?.kind === 'point' ? marked : marked?.kind === 'area' ? { x: marked.points[0]![0], y: marked.points[0]![1] } : null;
    const face = p ? faceAt(faces, p) : null;
    const room = plan.rooms.find((r) => r.id === id) ?? (face ? plan.rooms.find((r) => faceAt(faces, r.seed)?.key === face.key) : undefined);
    const wall = plan.walls.find((w) => w.id === id && w.kind === 'new' && !w.demolish);
    try {
      if (room) {
        const previous = review.activeProposal?.changes.find((c) => c.kind === 'floorFinish' && c.id === room.id);
        const alternatives = ['lvp', 'carpet', 'tile'] as const;
        const finish = alternatives.find((option) => option !== room.finish && (previous?.kind !== 'floorFinish' || option !== previous.finish))!;
        review.propose(plan, { summary: `Demo: ${finish === 'lvp' ? 'vinyl plank' : finish} in ${room.name}.`, changes: [{ kind: 'floorFinish', id: room.id, finish }] });
      } else if (wall) {
        const previous = review.activeProposal?.changes.find((c) => c.kind === 'wallHeight' && c.id === wall.id);
        const height = previous?.kind === 'wallHeight' ? previous.height + (previous.height > wall.height ? -3 : 3) : wall.height + (wall.height > 234 ? -6 : 6);
        review.propose(plan, { summary: `Demo: set planned wall height to ${height} in.`, changes: [{ kind: 'wallHeight', id: wall.id, height }] });
      } else return this.say('For this demo, select a planned wall or a named room. You can also mark a point in a named room.');
      this.draw();
      this.chat?.append('assistant', review.activeProposal!.summary);
      this.refreshChatControls(false);
      this.say('Preview ready on your wrist dock');
      this.setText('ai-demo-label', 'Try alternative');
    } catch (error) {
      this.say(error instanceof Error ? error.message : 'The preview could not be prepared.');
    }
  }

  private place(): void {
    const object = this.panel?.object3D;
    if (!object) return;
    this.player.head.getWorldPosition(this.head);
    this.player.head.getWorldQuaternion(this.orientation);
    this.yaw.setFromQuaternion(this.orientation, 'YXZ');
    this.yaw.set(0, this.yaw.y, 0, 'YXZ');
    this.orientation.setFromEuler(this.yaw);
    // Center the card above the main pointing area and face the viewer.
    this.aim.set(0, 0.05, -0.92).applyQuaternion(this.orientation);
    object.position.copy(this.head).add(this.aim);
    object.parent?.worldToLocal(object.position);
    object.lookAt(this.head);
  }

  private say(text: string): void {
    this.setText('ai-status', text);
  }

  private setText(id: string, text: string): void {
    this.doc?.getElementById<UIKit.Text>(id)?.setProperties({ text });
  }

  private refreshChatControls(live: boolean): void {
    const busy = this.aiRequest !== null;
    this.doc?.getElementById('ai-demo')?.setProperties({ display: live ? 'none' : 'flex' });
    this.doc?.getElementById('ai-new-chat')?.setProperties({ display: this.chat?.hasMessages ? 'flex' : 'none' });
    this.doc?.getElementById('ai-send')?.setProperties({ display: busy ? 'none' : 'flex' });
    this.doc?.getElementById('ai-stop')?.setProperties({ display: busy ? 'flex' : 'none' });
  }

  private setProgress(stage: AIProgress): void {
    this.progress = stage;
    this.elapsed = -1;
    this.renderProgress();
  }

  private renderProgress(): void {
    if (!this.progress) return;
    const seconds = Math.floor((performance.now() - this.startedAt) / 1000);
    if (seconds === this.elapsed) return;
    this.elapsed = seconds;
    this.say(PROGRESS[this.progress] + (seconds > 0 ? ` | ${seconds}s` : ''));
  }

  private cancelAIRequest(): void {
    this.aiRequest?.abort();
    this.chat?.popLastUser(this.pendingMessage);
    this.pendingMessage = undefined;
    this.aiRequest = null;
    this.progress = undefined;
    this.refreshChatControls(isLiveAI(loadAIConfig()));
  }

  private setKeyboard(open: boolean): void {
    if (open === this.keyboardOpen) return;
    this.keyboardOpen = open;
    this.doc?.getElementById('ai-keyboard')?.setProperties({ display: open ? 'flex' : 'none' });
    this.doc?.getElementById('ai-thread')?.setProperties({ display: open ? 'none' : 'flex' });
    this.doc?.getElementById('ai-navigation')?.setProperties({ display: open ? 'none' : 'flex' });
    this.setText('ai-keyboard-label', open ? 'Done typing' : 'In-app keyboard');
    if (!open) this.setShift(false);
  }

  private setShift(shift: boolean): void {
    this.keyboardShift = shift;
    this.doc?.getElementById('ai-key-shift')?.setProperties({ variant: shift ? 'primary' : 'secondary' } as never);
  }

  private typeKey(key: string): void {
    if (!this.keyboardOpen) return;
    const upper = this.keyboardShift && /^[a-z]$/.test(key);
    this.promptInput?.edit(upper ? key.toUpperCase() : key);
    if (upper) this.setShift(false);
  }

  private updateTranscript(value: string): void {
    if (this.transcript === value) return;
    this.transcript = value;
    // Keep the most recent text in view even for drafts longer than the composer.
    const characters = Array.from(value);
    const preview = characters.length > 340 ? '...' + characters.slice(-340).join('') : value;
    this.setText('ai-transcript-label', headsetText(preview) || 'Type or dictate a request');
  }

  private clearTranscript(): void {
    this.promptInput?.write('');
    this.updateTranscript('');
  }

  private resetConversation(): void {
    this.cancelAIRequest();
    this.history.length = 0;
    this.clearTranscript();
    this.setKeyboard(false);
    this.chat?.clear();
    this.refreshChatControls(isLiveAI(loadAIConfig()));
    this.say('');
  }

  private async send(app: Entity): Promise<void> {
    if (this.aiRequest) return;
    const config = loadAIConfig();
    const live = isLiveAI(config);
    this.refreshChatControls(live);
    this.promptInput?.read();
    const draft = this.transcript;
    const prompt = redactAISecrets(draft.trim());
    if (!prompt) return this.say(live ? 'Enter a request first.' : 'Enter a request first, or try the demo.');
    this.promptInput?.blur();
    this.setKeyboard(false);
    const userMessage = this.chat?.append('user', prompt);
    if (!live) {
      this.chat?.append('assistant', 'You are in Local demo. Try Preview demo, or connect a provider in AI Setup on the companion page.');
      this.refreshChatControls(false);
      this.clearTranscript();
      return this.say('');
    }
    const { session } = appContext();
    const base = session.store.plan;
    const review = session.review;
    const proposal = review.isCurrent(base) ? review.activeProposal : null;
    const kind = app.getValue(AppState, 'selectedKind');
    const id = app.getValue(AppState, 'selectedId');
    const request = new AbortController();
    const marks = structuredClone(this.marks);
    this.pendingMessage = userMessage;
    this.aiRequest = request;
    this.refreshChatControls(true);
    this.startedAt = performance.now();
    this.setProgress('prepare');
    try {
      const result = await aiService.ask({
        config, plan: base, marks, selection: kind && kind !== 'none' && id ? { kind, id } : null,
        prompt, history: this.history, activeProposal: proposal, photo: this.cameraFrame, signal: request.signal,
        onProgress: (stage) => { if (this.aiRequest === request) this.setProgress(stage); },
      });
      if (this.aiRequest !== request || request.signal.aborted) return;
      if (session.store.plan !== base || review.activeProposal !== proposal) {
        this.chat?.popLastUser(this.pendingMessage);
        this.say('The plan or preview changed while the AI was answering. Send again to use the current plan.');
        return;
      }
      if (result.proposal) review.propose(base, result.proposal);
      const reply = result.issue ? `${result.reply} ${result.issue}` : result.reply;
      this.history.push({ prompt, reply });
      if (this.history.length > HISTORY_LIMIT) this.history.shift();
      this.chat?.append('assistant', result.issue ? `${result.reply}\n\n${result.issue}` : result.reply);
      this.say(result.proposal ? 'Preview ready on your wrist dock' : '');
      if (this.transcript === draft) this.clearTranscript();
    } catch (error) {
      if (this.aiRequest === request && !request.signal.aborted) {
        this.chat?.append('assistant', error instanceof Error ? redactAISecrets(error.message) : 'The AI request could not be completed.');
        this.say('Could not send. Try again or edit your message.');
      }
    } finally {
      if (this.aiRequest === request) {
        this.aiRequest = null;
        this.pendingMessage = undefined;
        this.progress = undefined;
        this.refreshChatControls(true);
      }
    }
  }

  private stopInput(): void {
    this.cancelAIRequest();
    this.cameraRequest?.abort();
    this.cameraRequest = null;
    this.cameraFrame = null;
    this.promptInput?.close();
    this.setKeyboard(false);
  }

  private async look(): Promise<void> {
    if (!workspacePreferences().camera) return this.say('Enable camera input in AI Setup on the companion page first.');
    if (this.cameraRequest) return;
    const request = new AbortController();
    this.cameraRequest = request;
    if (!this.aiRequest) this.say('Requesting a camera frame…');
    try {
      this.cameraFrame = await captureService.takePhoto(request.signal, (ctx) =>
        drawFrameMarks(ctx, this.world.renderer.xr.getCamera().cameras[0] ?? this.world.camera, appContext().transform, this.marks));
      if (!this.aiRequest) this.say('Camera frame attached. Remove it before sending if you want a text-only request.');
    } catch {
      if (!request.signal.aborted && !this.aiRequest) this.say('The browser could not provide a camera frame.');
    } finally {
      if (this.cameraRequest === request) this.cameraRequest = null;
    }
  }
}
