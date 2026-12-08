import type { Input } from '@pmndrs/uikit-horizon';
import { captureService } from './capture/capture-service.js';
import { drawFrameMarks } from './capture/mark-frame.js';
import {
  BufferAttribute, BufferGeometry, createSystem, Euler, Group, LineBasicMaterial, LineSegments, Pressed, Quaternion,
  Vector3, VisibilityState, type Entity, type UIKit, type UIKitMLAsset,
} from '@iwsdk/core';
import { AppState, Tool } from './app-state-component.js';
import { layerShown } from './app/show-layers.js';
import { appContext } from './app/context.js';
import { planSpace, roomState } from './app/plan-space.js';
import { workspacePreferences } from './app/workspace-preferences.js';
import { worldToPlan } from './core/alignment.js';
import { pickDesignSurface, type Ray3 } from './core/pick.js';
import { pointMarkFromHit, type SpatialMark } from './core/marks.js';
import { faceAt, findRoomFaces } from './core/rooms.js';
import { INCH_M } from './core/units.js';
import { RightSelectTracker } from './input/right-select.js';
import { surfaceProbe } from './tools/surface-probe.js';
import { setPanelActive } from './ui/panel-active.js';
import { uiFocus } from './ui/ui-focus.js';

const READY = 'Describe a change or point at a surface.';
type XYZ = [number, number, number];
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
  private readonly path: XYZ[] = [];
  private readonly overlay = new Group();
  private readonly material = new LineBasicMaterial({ color: 0x46e2bc });
  private readonly lines = new LineSegments(new BufferGeometry(), this.material);
  private start: PointMark | null = null;
  private baseId = '';
  private serial = 0;
  private open = false;
  private readonly yaw = new Euler(0, 0, 0, 'YXZ');
  private cameraRequest: AbortController | null = null;
  private cameraFrame: Blob | null = null;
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
    const input = this.doc?.getElementById<Input>('ai-transcript');
    if (input) {
      input.name = 'ai-transcript';
      const native = input.input.element;
      native.maxLength = 500;
      native.inputMode = 'text';
      native.setAttribute('aria-label', 'Design request');
      // Quest's system keyboard focuses the DOM input and may scroll it into
      // view while typing. Keep UIKit's invisible input inside the viewport.
      native.style.position = 'fixed';
      native.style.left = '0';
      native.style.width = '1px';
      native.style.height = '1px';
      on('ai-transcript', () => {
        if (native.ownerDocument.activeElement !== native) native.focus({ preventScroll: true });
      });
      input.setProperties({ disabled: true, value: '', onValueChange: (value: string) => {
        this.transcript = value;
        input.setProperties({ value });
      } });
    }
    on('ai-send', () => {
      const text = this.transcript.trim();
      if (!text) return this.say('Enter a request first, or try the demo.');
      input?.input.blur();
      this.say(`Demo mode received: "${text}". Custom prompts require an AI provider. See AI Setup in the companion.`);
    });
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
      this.marks.length = 0;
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
        }
        this.doc?.getElementById<Input>('ai-transcript')?.setProperties({ value: this.transcript, disabled: false });
        this.say(session.review.activeProposal?.summary ?? READY);
        this.setText('ai-demo-label', session.review.activeProposal ? 'Try alternative' : 'Preview demo');
      } else {
        this.start = null;
        this.draw();
        this.stopInput();
      }
    }
    this.overlay.visible = inXR && roomState.ready && (this.marks.length > 0 || this.start !== null);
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
      const select = input.getSelectState('right');
      const hit = !uiFocus.onPanel && (select.start || select.active || select.end) ? this.markSurface(app) : null;
      const event = this.tracker.update(input, this.queries.pressed.entities.size, this.world.renderer.xr.getSession(), () => {
        this.path.length = 0;
        this.start = hit ? pointMarkFromHit(`mark-${++this.serial}`, appContext().transform, hit.p, hit.n) : null;
        if (this.start) this.path.push([this.start.x, this.start.y, this.start.z]);
      });
      if (this.start && hit && this.path.length < 96 && select.active) this.samplePath(hit);
      if (event) {
        if (this.start && !event.pressedUi && !uiFocus.onPanel) {
          if (hit && this.path.length < 96) this.samplePath(hit);
          const s = this.start;
          this.marks.push(this.path.length < 3 ? s : { id: s.id, surface: s.surface, kind: 'area', points: [...this.path], normal: s.normal! });
        }
        this.start = null;
        this.draw();
      }
    } else if (this.start) {
      this.start = null;
      this.draw();
    }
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
      (f) => f.shape === 'rect' ? rects : f.shape === 'box' && (f.category === 'soffit' ? soffits : boxes));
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
      this.draw();
    }
  }

  private draw(): void {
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
    if (this.start) {
      const n = this.start.normal!;
      const offset = ([x, y, z]: XYZ): XYZ => [x + n[0] * 0.35, y + n[1] * 0.35, z + n[2] * 0.35];
      for (let i = 1; i < this.path.length; i++) {
        point(offset(this.path[i - 1]!));
        point(offset(this.path[i]!));
      }
    }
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
    this.yaw.setFromQuaternion(this.orientation, 'YXZ');
    this.yaw.set(0, this.yaw.y, 0, 'YXZ');
    this.orientation.setFromEuler(this.yaw);
    this.aim.set(0.30, -0.08, -0.92).applyQuaternion(this.orientation);
    object.position.copy(this.head).add(this.aim);
    object.quaternion.copy(this.orientation);
  }

  private say(text: string): void {
    this.setText('ai-response', text);
  }

  private setText(id: string, text: string): void {
    this.doc?.getElementById<UIKit.Text>(id)?.setProperties({ text });
  }

  private stopInput(): void {
    this.cameraRequest?.abort();
    this.cameraRequest = null;
    this.cameraFrame = null;
    const input = this.doc?.getElementById<Input>('ai-transcript');
    input?.input.blur();
    input?.setProperties({ disabled: true });
  }

  private async look(): Promise<void> {
    if (!workspacePreferences().camera) return this.say('Enable camera input in AI Setup on the companion page first.');
    if (this.cameraRequest) return;
    const request = new AbortController();
    this.cameraRequest = request;
    this.say('Requesting a camera frame…');
    try {
      this.cameraFrame = await captureService.takePhoto(request.signal, (ctx) =>
        drawFrameMarks(ctx, this.world.renderer.xr.getCamera().cameras[0] ?? this.world.camera, appContext().transform, this.marks));
      this.say('Camera frame captured with spatial marks. It stays on this device in demo mode.');
    } catch {
      if (!request.signal.aborted) this.say('The browser could not provide a camera frame.');
    } finally {
      if (this.cameraRequest === request) this.cameraRequest = null;
    }
  }
}
