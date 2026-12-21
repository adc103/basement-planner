import {
  createSystem,
  Euler,
  Quaternion,
  UIKit,
  Vector3,
  type Entity,
  type Object3D,
  type UIKitMLAsset,
} from '@iwsdk/core';
import type { AISelection } from '../core/aiContext.js';
import { isPanelOutOfRange } from './spatial-panel.js';
import { appContext } from '../app/context.js';
import { roomState, planSpace } from '../app/plan-space.js';
import { elementAnchor, type Anchor } from '../core/aiSpatial.js';
import { INCH_M } from '../core/units.js';
import { type SpatialSurface, type SurfaceAction, type SurfaceBind } from '../core/spatialUI.js';
import { setPanelActive } from './panel-active.js';
import { feedback } from '../input/feedback.js';

/** A single panel pose: offset toward viewer and sideways, reachable, no roll. */
export function placeSpatialSurface(
  panel: Object3D,
  head: Object3D,
  anchor?: Anchor,
  space?: Object3D,
  workspace?: Object3D,
): void {
  const viewer = head.getWorldPosition(new Vector3());
  const orientation = head.getWorldQuaternion(new Quaternion());
  const angles = new Euler().setFromQuaternion(orientation, 'YXZ');
  const forward = new Vector3(-Math.sin(angles.y), 0, -Math.cos(angles.y));
  const right = new Vector3(Math.cos(angles.y), 0, -Math.sin(angles.y));
  const p = anchor
    ? new Vector3(anchor.x * INCH_M, anchor.z * INCH_M, anchor.y * INCH_M)
    : viewer.clone().addScaledVector(forward, 0.95);
  if (anchor) {
    space?.localToWorld(p);
    const toward = viewer.clone().sub(p);
    toward.y = 0;
    if (toward.lengthSq() < 1e-6) toward.copy(forward).negate();
    p.addScaledVector(toward.normalize(), 0.26);
  }
  p.addScaledVector(right, anchor ? -0.32 : 0.24);
  p.y = Math.max(viewer.y - 0.38, Math.min(viewer.y + 0.24, p.y + 0.18));
  const ray = p.clone().sub(viewer);
  if (ray.lengthSq() < 1e-6) ray.copy(forward);
  // A target behind the viewer opens in front instead of requiring a blind turn.
  if (ray.dot(forward) < 0.15) ray.copy(forward).multiplyScalar(0.95).addScaledVector(right, 0.24);
  const distance = Math.max(0.55, Math.min(1.8, ray.length()));
  p.copy(viewer).addScaledVector(ray.normalize(), distance);
  // Reserve separate sightlines for the full chat and its spatial controls.
  // This is a spawn-time decision; never move the user's chat or track the head each frame.
  if (workspace?.visible) {
    const chat = workspace.getWorldPosition(new Vector3()).sub(viewer);
    const target = p.clone().sub(viewer);
    const chatDepth = chat.dot(forward),
      targetDepth = target.dot(forward);
    if (chatDepth > 0.15 && targetDepth > 0.15) {
      const chatAngle = Math.atan2(chat.dot(right), chatDepth);
      const targetAngle = Math.atan2(target.dot(right), targetDepth);
      // Wide chat (920 px) and 400 px surface at the scene's authored scale.
      const gap = Math.atan2(0.4, Math.hypot(chat.x, chat.z)) + Math.atan2(0.18, Math.hypot(target.x, target.z)) + 0.06;
      if (Math.abs(targetAngle - chatAngle) < gap) {
        const angle = chatAngle + gap < 1.3 ? chatAngle + gap : chatAngle - gap;
        const radius = Math.hypot(target.x, target.z);
        p.copy(viewer)
          .addScaledVector(forward, Math.cos(angle) * radius)
          .addScaledVector(right, Math.sin(angle) * radius);
        p.y = viewer.y + target.y;
      }
    }
  }
  const dx = viewer.x - p.x,
    dz = viewer.z - p.z;
  const pitch = Math.max(
    (-25 * Math.PI) / 180,
    Math.min((25 * Math.PI) / 180, Math.atan2(p.y - viewer.y, Math.hypot(dx, dz))),
  );
  orientation.setFromEuler(angles.set(pitch, Math.atan2(dx, dz), 0, 'YXZ'));
  if (panel.parent) orientation.premultiply(panel.parent.getWorldQuaternion(new Quaternion()).invert());
  panel.position.copy(p);
  panel.parent?.worldToLocal(panel.position);
  panel.quaternion.copy(orientation);
  panel.updateMatrixWorld(true);
}

type Dispatch = (action: SurfaceAction) => string | undefined;
export interface SurfaceRead {
  param(bind: SurfaceBind): number | undefined;
  included(index: number): boolean;
  count(): number;
  kept(): number;
  subscribe(fn: () => void): () => void;
}
type Slider = Extract<SpatialSurface['blocks'][number], { kind: 'slider' }>;
type SliderRow = { block: Slider; label: UIKit.Text; bar: UIKit.Container };
type CheckRow = { index: number; label: UIKit.Text };
export class SpatialSurfaceSystem extends createSystem({}) {
  private panel?: Entity;
  private doc?: UIKitMLAsset;
  private body?: UIKit.Container;
  private footer?: UIKit.Container;
  private status?: UIKit.Text;
  private active?: SpatialSurface;
  private walking = false;

  setWalkthrough(walking: boolean): void {
    if (this.walking === walking) return;
    this.walking = walking;
    if (!this.active) return;
    if (!walking && !appContext().session.review.activeProposal) this.dismiss();
    else {
      if (!walking) this.refreshControls();
      setPanelActive(this.panel, !walking);
    }
  }
  private inspectorTarget?: AISelection;

  replacesInspector(kind: string, id: string): boolean {
    return this.inspectorTarget?.id === id && this.inspectorTarget.kind === kind;
  }

  syncInspector(kind: string, id: string, available: boolean, moving: boolean): boolean {
    if (!this.inspectorTarget) return false;
    if (!available || !this.replacesInspector(kind, id)) {
      this.dismiss();
      return false;
    }
    if (this.panel?.object3D?.visible === moving) setPanelActive(this.panel, !moving);
    return true;
  }

  private dispatch?: Dispatch;
  private serial = 0;
  private readonly listeners: (() => void)[] = [];
  private baseId = '';
  private read?: SurfaceRead;
  private unsubscribe?: () => void;
  private readonly sliderRows: SliderRow[] = [];
  private readonly checkRows: CheckRow[] = [];
  private readonly applyLabels: UIKit.Text[] = [];
  init(): void {
    this.panel = this.world.getSceneEntity('spatial-surface');
    this.doc = this.world.getSceneObject<UIKitMLAsset>('spatial-surface');
    this.body = this.doc?.getElementById<UIKit.Container>('spatial-surface-body') ?? undefined;
    this.footer = this.doc?.getElementById<UIKit.Container>('spatial-surface-footer') ?? undefined;
    this.status = this.doc?.getElementById<UIKit.Text>('spatial-surface-status') ?? undefined;
    const close = this.doc?.getElementById('spatial-surface-dismiss');
    const onClose = () => {
      feedback.unlock();
      this.dismiss();
    };
    if (close) {
      close.name = 'spatial-surface-dismiss';
      close.addEventListener('click', onClose);
    }
    const xr = this.world.renderer.xr;
    const end = () => this.dismiss();
    xr.addEventListener('sessionend', end);
    this.cleanupFuncs.push(() => {
      close?.removeEventListener('click', onClose);
      xr.removeEventListener('sessionend', end);
      this.dismiss();
    });
    setPanelActive(this.panel, false);
  }
  /** All UIKit creation and disposal happen only on a response or explicit click. */
  /** note: what the card says under its title until a control is used (an answer from Ask here). */
  show(surface: SpatialSurface, dispatch: Dispatch, read?: SurfaceRead, note?: string, shortcut?: AISelection): boolean {
    if (!this.panel?.object3D || !this.body || !this.footer || !this.world.renderer.xr.getSession() || !roomState.ready)
      return false;
    // Reuse the inspector position or the user's moved choices panel on follow-up.
    const source = shortcut && this.replacesInspector(shortcut.kind, shortcut.id)
      ? this.panel.object3D : this.world.getSceneEntity('inspector')?.object3D;
    const reuse = shortcut && source?.visible && !isPanelOutOfRange(source, this.player.head);
    this.dismiss();
    this.inspectorTarget = shortcut;
    this.active = surface;
    this.dispatch = dispatch;
    this.read = read;
    this.serial = 0;
    const { session } = appContext();
    this.baseId = session.store.plan.createdAt;
    const plan = session.review.previewPlan ?? session.store.plan;
    const a = surface.anchor;
    const anchor = a.kind === 'element' ? elementAnchor(plan, a.targetKind, a.id) : a.kind === 'point' ? a : undefined;
    this.doc?.getElementById<UIKit.Text>('spatial-surface-title')?.setProperties({ text: surface.title });
    this.say(note || 'Choose an option.');
    for (const block of surface.blocks) {
      const group = new UIKit.Container({ width: '100%', flexDirection: 'column', gap: 5 });
      this.body.add(group);
      if (block.kind === 'stats') {
        const row = new UIKit.Container({ flexDirection: 'row', gap: 5, flexWrap: 'wrap' });
        group.add(row);
        for (const item of block.items) {
          const pill = new UIKit.Container({
            backgroundColor: '#35434b',
            borderRadius: 7,
            padding: 8,
            gap: 3,
            flexGrow: 1,
            flexBasis: 90,
          });
          pill.add(this.text(item.label, 13, '#b8bbc0'), this.text(item.value, 19));
          row.add(pill);
        }
      } else if (block.kind === 'swatches') {
        if (block.label) group.add(this.text(block.label, 17));
        const row = new UIKit.Container({ flexDirection: 'row', gap: 6, flexWrap: 'wrap' });
        group.add(row);
        for (const item of block.items) {
          const button = this.button('swatch', item.label, {
            kind: 'previewMaterial',
            target: block.target,
            material: item,
          });
          button.add(
            new UIKit.Container({
              height: 24,
              width: '100%',
              backgroundColor: item.hex,
              borderRadius: 4,
              pointerEvents: 'none',
            }),
          );
          button.setProperties({ flexBasis: 105, flexGrow: 1 });
          row.add(button);
        }
      } else if (block.kind === 'choices') {
        if (block.prompt) group.add(this.text(block.prompt, 17));
        for (const item of block.items) {
          const button = this.button('choice', item.label, item.action);
          if (item.subtitle) button.add(this.text(item.subtitle, 13, '#b8bbc0'));
          group.add(button);
        }
      } else if (block.kind === 'slider') {
        group.add(this.text(block.label, 17));
        const row = new UIKit.Container({ flexDirection: 'row', alignItems: 'center', gap: 6 });
        group.add(row);
        const track = new UIKit.Container({ flexGrow: 1, minWidth: 70, gap: 4, flexDirection: 'column' });
        const label = this.text('', 16);
        const rail = new UIKit.Container({ height: 8, width: '100%', backgroundColor: '#36404b', borderRadius: 4 });
        const bar = new UIKit.Container({
          height: 8,
          width: '0%',
          backgroundColor: '#46e2bc',
          borderRadius: 4,
          pointerEvents: 'none',
        });
        rail.add(bar);
        track.add(label, rail);
        const less = this.button('slider-less', '-', () => this.sliderAction(block, -1));
        const more = this.button('slider-more', '+', () => this.sliderAction(block, 1));
        less.setProperties({ width: 54, flexShrink: 0, alignItems: 'center', justifyContent: 'center' });
        more.setProperties({ width: 54, flexShrink: 0, alignItems: 'center', justifyContent: 'center' });
        row.add(less, track, more);
        this.sliderRows.push({ block, label, bar });
      } else if (block.kind === 'checklist') {
        for (const item of block.items) {
          const row = new UIKit.Container({ flexDirection: 'row', alignItems: 'center', gap: 6, width: '100%' });
          const label = this.text(item.label, 16);
          label.setProperties({ flexGrow: 1 });
          row.add(label);
          const button = this.button('check', 'Drop', () => ({
            kind: 'toggleProposalChange',
            changeIndex: item.changeIndex,
            checked: !this.read?.included(item.changeIndex),
          }));
          this.checkRows.push({ index: item.changeIndex, label: button.children[0] as UIKit.Text });
          row.add(button);
          group.add(row);
        }
      } else if (block.kind === 'actions') {
        const row = new UIKit.Container({ flexDirection: 'row', flexWrap: 'wrap', gap: 6 });
        group.add(row);
        for (const item of block.items)
          row.add(this.button('action', item.label, item.action, item.variant === 'primary'));
      }
    }
    // Local swatches always have an explicit review exit, even if the model
    // omitted its optional footer. No edit is committed by a material tap.
    const review = surface.blocks.some(
      b => b.kind === 'swatches' || b.kind === 'checklist' || (b.kind === 'slider' && b.bind.kind !== 'proposal'),
    );
    if (review || shortcut) {
      const row = new UIKit.Container({ flexDirection: 'row', gap: 6, flexWrap: 'wrap' });
      const actions = surface.blocks.flatMap((b) => (b.kind === 'actions' ? b.items.map((i) => i.action.kind) : []));
      if (review && !actions.includes('applyProposal'))
        row.add(this.button('apply', 'Apply preview', { kind: 'applyProposal' }, true));
      if (review && !actions.includes('discardProposal'))
        row.add(this.button('discard', 'Discard preview', { kind: 'discardProposal' }));
      if (shortcut && !actions.includes('openChat'))
        row.add(this.button('chat', 'Chat', { kind: 'openChat' }));
      if (row.children.length) this.footer.add(row);
      else row.dispose();
    }
    this.footer.setProperties({ display: this.footer.children.length ? 'flex' : 'none' });
    if (reuse && source) {
      this.panel.object3D.position.copy(source.position);
      this.panel.object3D.quaternion.copy(source.quaternion);
    } else placeSpatialSurface(
      this.panel.object3D,
      this.player.head,
      anchor,
      planSpace,
      this.world.getSceneEntity('workspace')?.object3D,
    );
    setPanelActive(this.panel, !this.walking);
    this.refreshControls();
    this.unsubscribe = read?.subscribe(() => this.refreshControls());
    return true;
  }
  private text(text: string, fontSize = 16, color = '#f4f4f5'): UIKit.Text {
    return new UIKit.Text({ text, fontSize, color, pointerEvents: 'none', minWidth: 0, flexShrink: 1 });
  }
  private button(
    kind: string,
    label: string,
    action: SurfaceAction | (() => SurfaceAction),
    primary = false,
  ): UIKit.Container {
    const id = 'spatial-' + kind + '-' + ++this.serial;
    const button = new UIKit.Container(
      {
        id,
        flexDirection: 'column',
        gap: 4,
        minHeight: 40,
        padding: 8,
        borderRadius: 7,
        backgroundColor: primary ? '#176b60' : '#35434b',
        pointerEvents: 'auto',
        cursor: 'pointer',
      },
      ['tactile'],
    );
    button.name = id;
    const text = this.text(label);
    button.add(text);
    if (typeof action !== 'function' && action.kind === 'applyProposal') this.applyLabels.push(text);
    const click = () => {
      feedback.unlock();
      try {
        const next = typeof action === 'function' ? action() : action;
        if (next.kind === 'dismiss') {
          this.dismiss();
          return;
        }
        const status = this.dispatch?.(next);
        if (status && this.active) this.say(status);
        this.refreshControls();
      } catch (error) {
        this.say(error instanceof Error ? error.message : 'Could not perform that action.');
      }
    };
    button.addEventListener('click', click);
    this.listeners.push(() => button.removeEventListener('click', click));
    return button;
  }
  private sliderAction(block: Slider, direction: number): SurfaceAction {
    const current = this.read?.param(block.bind);
    if (current === undefined) throw Error('This slider target is no longer available.');
    const next = Math.max(block.min, Math.min(block.max, Math.round((current + block.step * direction) * 1e6) / 1e6));
    return { kind: 'setParam', bind: block.bind, value: next };
  }
  private refreshControls(): void {
    if (!this.read) return;
    for (const { block, label, bar } of this.sliderRows) {
      const v = this.read.param(block.bind);
      label.setProperties({ text: v === undefined ? 'Unavailable' : Math.round(v * 100) / 100 + ' ' + block.unit });
      const percent =
        v === undefined ? 0 : Math.max(0, Math.min(100, (100 * (v - block.min)) / (block.max - block.min)));
      bar.setProperties({ width: (percent + '%') as `${number}%` });
    }
    for (const { index, label } of this.checkRows)
      label.setProperties({
        text: this.read.included(index) ? 'Drop' : 'Keep',
        color: this.read.included(index) ? '#9ef3d7' : '#ffb4a8',
      });
    const count = this.read.count(),
      kept = this.read.kept();
    for (const label of this.applyLabels)
      label.setProperties({ text: count ? 'Apply ' + kept + ' of ' + count : 'Apply preview' });
  }
  say(text: string): void {
    this.status?.setProperties({ text });
  }
  dismiss(): void {
    setPanelActive(this.panel, false);
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.active = undefined;
    this.inspectorTarget = undefined;
    this.dispatch = undefined;
    this.read = undefined;
    this.sliderRows.length = this.checkRows.length = this.applyLabels.length = 0;
    for (const remove of this.listeners) remove();
    this.listeners.length = 0;
    for (const parent of [this.body, this.footer])
      if (parent)
        while (parent.children.length) {
          const child = parent.children[0];
          child.removeFromParent();
          if (child instanceof UIKit.Component) this.disposeTree(child);
        }
  }
  private disposeTree(node: UIKit.Component<any>): void {
    for (const child of [...node.children]) if (child instanceof UIKit.Component) this.disposeTree(child);
    node.dispose();
  }
  update(): void {
    if (this.active && (!roomState.ready || this.baseId !== appContext().session.store.plan.createdAt)) this.dismiss();
  }
}
