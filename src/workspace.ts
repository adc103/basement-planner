import {
  BufferAttribute, BufferGeometry, createSystem, Group, LineBasicMaterial, LineSegments, Pressed, Quaternion,
  Vector3, VisibilityState, type Entity, type UIKit, type UIKitMLAsset,
} from '@iwsdk/core';
import { AppState, Tool } from './app-state-component.js';
import { appContext } from './app/context.js';
import { planSpace, roomState } from './app/plan-space.js';
import { workspacePreferences } from './app/workspace-preferences.js';
import { worldToPlan } from './core/alignment.js';
import type { Proposal } from './core/proposal.js';
import { pointMarkFromHit, type SpatialMark } from './core/marks.js';
import { wallEnds } from './core/ops.js';
import { faceAt, findRoomFaces } from './core/rooms.js';
import { INCH_M } from './core/units.js';
import { RightSelectTracker } from './input/right-select.js';
import { surfaceProbe } from './tools/surface-probe.js';
import { setPanelActive } from './ui/panel-active.js';
import { uiFocus } from './ui/ui-focus.js';

const READY = 'Ready when you are. Talk or point at a surface.';

type XYZ = [number, number, number];
type PointMark = Extract<SpatialMark, { kind: 'point' }>;
type Dictation = {
  start(): void;
  abort(): void;
  stop(): void;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
  onend: (() => void) | null;
};

export class WorkspaceSystem extends createSystem({
  app: { required: [AppState] },
  pressed: { required: [Pressed] },
}) {
  private panel?: Entity;
  private doc?: UIKitMLAsset;
  private readonly head = new Vector3();
  private readonly aim = new Vector3();
  private readonly orientation = new Quaternion();
  private readonly tracker = new RightSelectTracker();
  private readonly marks: SpatialMark[] = [];
  private readonly path: XYZ[] = [];
  private readonly overlay = new Group();
  private readonly material = new LineBasicMaterial({ color: 0x46e2bc });
  private readonly lines = new LineSegments(new BufferGeometry(), this.material);
  private start: PointMark | null = null;
  private baseId = '';
  private drawnProposal: Proposal | null = null;
  private drawnCompare: 'before' | 'after' = 'after';
  private serial = 0;
  private open = false;
  private cameraFrame: Blob | null = null;
  private cameraRequest = 0;
  private dictation: Dictation | null = null;
  private response = READY;
  private listening = false;
  private sendPending = false;
  private canSend = false;
  private transcript = '';
  private selectedKind = '';
  private selectedId = '';
  private paintedMarks = -1;
  private loadedDraft = '';
  private paintedCamera = false;

  init(): void {
    this.panel = this.world.getSceneEntity('workspace');
    this.doc = this.world.getSceneObject<UIKitMLAsset>('workspace');
    setPanelActive(this.panel, false);
    this.overlay.name = 'AI spatial context';
    this.lines.frustumCulled = false;
    this.overlay.add(this.lines);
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
      app.setValue(AppState, 'workspaceOpen', false);
      if (!appContext().session.review.activeProposal) app.setValue(AppState, 'tool', Tool.None);
    });
    on('ai-clear', () => {
      this.marks.pop();
      this.draw();
    });
    on('ai-demo', (app) => this.propose(app));
    on('ai-look', () => {
      if (this.cameraFrame) {
        this.cameraFrame = null;
        this.say('Camera frame removed. Tap Camera to take another.');
      } else void this.look();
    });
    on('ai-talk', (app) => this.talkOrSend(app));
    this.cleanupFuncs.push(() => {
      this.stopInput();
      this.overlay.removeFromParent();
      this.lines.geometry.dispose();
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
    const inXR = this.world.visibilityState.peek() !== VisibilityState.NonImmersive;
    if (!inXR && (this.open || session.review.activeProposal || app.getValue(AppState, 'tool') === Tool.Workspace)) {
      session.review.discard();
      app.setValue(AppState, 'workspaceOpen', false);
      app.setValue(AppState, 'tool', Tool.None);
    }
    if (this.baseId !== current.createdAt) {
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
          this.transcript = draft;
          this.canSend = !!draft.trim();
        }
        this.updateTalkLabel();
        this.setText('ai-transcript', this.transcript);
        this.say(session.review.activeProposal?.summary ?? READY);
        this.setText('ai-demo-label', session.review.activeProposal ? 'Try alternative' : 'Preview demo');
      } else {
        this.start = null;
        this.stopInput();
      }
    }
    this.overlay.visible = inXR && app.getValue(AppState, 'tool') === Tool.Workspace;
    if (this.drawnProposal !== session.review.activeProposal || this.drawnCompare !== session.review.previewCompareMode) this.draw();
    if (!show) return;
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
      this.setText('ai-context', context.join(' / ') || 'Pinch to mark a point. Hold and trace to mark an area.');
      this.doc?.getElementById('ai-clear')?.setProperties({ display: this.marks.length ? 'flex' : 'none' });
      this.setText('ai-look-label', this.cameraFrame ? 'Remove frame' : 'Camera');
    }
    if (roomState.ready && !session.review.activeProposal) {
      const input = this.input.xr;
      const event = this.tracker.update(input, this.queries.pressed.entities.size, this.world.renderer.xr.getSession(), () => {
        this.path.length = 0;
        this.start = uiFocus.onPanel || !surfaceProbe.hit ? null : this.hitPoint();
        if (this.start) this.path.push([this.start.x, this.start.y, this.start.z]);
      });
      if (this.start && surfaceProbe.hit && !uiFocus.onPanel && this.path.length < 96 && input.getSelectState('right').active) this.samplePath();
      if (event) {
        if (this.start && !event.pressedUi && !uiFocus.onPanel) {
          if (surfaceProbe.hit && this.path.length < 96) this.samplePath();
          const s = this.start;
          this.marks.push(this.path.length < 3 ? s : { id: s.id, surface: s.surface, kind: 'area', points: [...this.path], normal: s.normal! });
          this.draw();
        }
        this.start = null;
      }
    } else {
      this.start = null;
    }
  }

  private hitPoint(): PointMark {
    return pointMarkFromHit(`mark-${++this.serial}`, appContext().transform, surfaceProbe.p, surfaceProbe.n);
  }

  private samplePath(): void {
    const p = worldToPlan(appContext().transform, surfaceProbe.p);
    const z = surfaceProbe.p.y / INCH_M;
    const last = this.path.at(-1)!;
    if (Math.hypot(last[0] - p.x, last[1] - p.y, last[2] - z) < 2) return;
    const s = this.start!;
    const n = s.normal!;
    const off = (p.x - s.x) * n[0] + (p.y - s.y) * n[1] + (z - s.z) * n[2];
    if (Math.abs(off) < 3) this.path.push([p.x - off * n[0], p.y - off * n[1], z - off * n[2]]);
  }

  private draw(): void {
    const { store, review } = appContext().session;
    this.drawnProposal = review.activeProposal;
    this.drawnCompare = review.previewCompareMode;
    const vertices: number[] = [];
    const point = (p: XYZ) => vertices.push(p[0] * INCH_M, p[2] * INCH_M, p[1] * INCH_M);
    const polygon = (points: XYZ[]) => points.forEach((p, i) => { point(p); point(points[(i + 1) % points.length]!); });
    for (const mark of this.marks) {
      const n = mark.normal ?? [0, 0, 1];
      if (mark.kind === 'area') polygon(mark.points.map(([x, y, z]) => [x + n[0] * 0.3, y + n[1] * 0.3, z + n[2] * 0.3]));
      else {
        this.aim.set(...n).normalize();
        this.orientation.setFromUnitVectors(this.head.set(0, 0, 1), this.aim);
        const cx = mark.x + n[0] * 0.3, cy = mark.y + n[1] * 0.3, cz = mark.z + n[2] * 0.3;
        const ring: XYZ[] = [];
        for (let i = 0; i < 16; i++) {
          const a = i * Math.PI / 8;
          this.head.set(3 * Math.cos(a), 3 * Math.sin(a), 0).applyQuaternion(this.orientation);
          ring.push([cx + this.head.x, cy + this.head.y, cz + this.head.z]);
        }
        polygon(ring);
      }
    }
    if (review.activeProposal && review.previewCompareMode === 'after') {
      const plan = review.effectivePlan(store.plan);
      for (const wall of plan.walls) {
        if (!review.changedWalls.has(wall.id)) continue;
        const { a, b } = wallEnds(plan, wall);
        polygon([[a.x, a.y, 0], [a.x, a.y, wall.height], [b.x, b.y, wall.height], [b.x, b.y, 0]]);
      }
      const faces = review.changedRooms.size ? findRoomFaces(plan) : [];
      for (const room of plan.rooms) {
        const face = review.changedRooms.has(room.id) ? faceAt(faces, room.seed) : null;
        if (face) polygon(face.inner.map((p) => [p.x, p.y, 0.35]));
      }
    }
    // Replace the GPU buffer only when marks or proposal change.
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(new Float32Array(vertices), 3));
    const previous = this.lines.geometry;
    this.lines.geometry = geometry;
    previous.dispose();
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
      this.say(review.activeProposal!.summary);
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
    this.aim.set(0.30, -0.12, -0.92).applyQuaternion(this.orientation);
    object.position.copy(this.head).add(this.aim);
    object.lookAt(this.head);
  }

  private say(text: string): void {
    this.response = text;
    this.setText('ai-response', text);
  }

  private setText(id: string, text: string): void {
    this.doc?.getElementById<UIKit.Text>(id)?.setProperties({ text });
  }

  private stopInput(): void {
    this.cameraRequest++;
    this.cameraFrame = null;
    const dictation = this.dictation;
    this.dictation = null;
    this.listening = false;
    this.sendPending = false;
    dictation?.abort();
  }

  private updateTalkLabel(): void {
    this.setText('ai-talk-label', this.listening || this.canSend ? 'Send' : 'Talk');
  }

  private talkOrSend(app: Entity): void {
    if (this.sendPending) return;
    if (this.dictation) {
      this.sendPending = true;
      try {
        this.dictation.stop();
      } catch {
        this.dictation = null;
        this.sendPending = false;
        this.listening = false;
        this.updateTalkLabel();
        if (this.canSend) this.sendDraft(app);
        else this.say(READY);
      }
      return;
    }
    if (this.canSend) {
      this.sendDraft(app);
      return;
    }
    const w = window as Window & { SpeechRecognition?: new () => Dictation; webkitSpeechRecognition?: new () => Dictation };
    const Recognition = w.SpeechRecognition ?? w.webkitSpeechRecognition;
    if (!Recognition) return this.say('Voice input is unavailable in this browser. Try the demo or enter a draft in AI Setup.');
    const input = new Recognition();
    input.continuous = true;
    input.interimResults = true;
    input.onresult = (event) => {
      if (this.dictation !== input) return;
      this.transcript = Array.from(event.results, (result) => result[0]?.transcript ?? '').join(' ').trim().slice(0, 500);
      this.canSend = !!this.transcript;
      this.setText('ai-transcript', this.transcript);
    };
    input.onerror = (event) => {
      if (this.dictation !== input || event.error === 'no-speech') return;
      this.say('Voice input stopped. You can still use the demo.');
    };
    input.onend = () => {
      if (this.dictation !== input) return;
      this.dictation = null;
      this.listening = false;
      const send = this.sendPending;
      this.sendPending = false;
      this.updateTalkLabel();
      if (send && this.canSend) this.sendDraft(app);
      else if (this.canSend) this.say('Ready to send.');
      else if (this.response === 'Listening...') this.say('Ready when you are. Tap Talk to listen again.');
    };
    this.dictation = input;
    try {
      input.start();
      this.listening = true;
      this.setText('ai-transcript', '');
      this.updateTalkLabel();
      this.say('Listening...');
    } catch {
      this.dictation = null;
      this.say('Could not start voice input.');
    }
  }

  private sendDraft(app: Entity): void {
    this.canSend = false;
    this.updateTalkLabel();
    this.propose(app);
  }

  private async look(): Promise<void> {
    if (!workspacePreferences().camera) return this.say('Enable camera input in AI Setup on the companion page first.');
    if (!navigator.mediaDevices?.getUserMedia) return this.say('No browser camera is available in this session.');
    const request = ++this.cameraRequest;
    this.say('Requesting a camera frame…');
    let stream: MediaStream | undefined;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 768 } } });
      if (request !== this.cameraRequest) return;
      const video = document.createElement('video');
      video.muted = true;
      video.playsInline = true;
      video.srcObject = stream;
      await video.play();
      if (request !== this.cameraRequest) return;
      const canvas = document.createElement('canvas');
      canvas.width = Math.min(768, video.videoWidth);
      canvas.height = Math.round(canvas.width * video.videoHeight / video.videoWidth);
      const ctx = canvas.getContext('2d');
      if (!ctx || !canvas.width || !canvas.height) throw new Error('Camera frame unavailable.');
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      const frame = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.8));
      if (request !== this.cameraRequest) return;
      if (!frame) throw new Error('Camera frame unavailable.');
      this.cameraFrame = frame;
      this.say('Camera frame captured. The local demo keeps it on this device.');
    } catch {
      if (request === this.cameraRequest) this.say('The browser could not provide a camera frame.');
    } finally {
      stream?.getTracks().forEach((track) => track.stop());
    }
  }
}
