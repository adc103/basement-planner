/** The app's wrist menu, for this page: the same colors, sizes and place above the left wrist, with depth controls. */
import { CanvasTexture, LinearMipmapLinearFilter, Mesh, MeshBasicMaterial, PlaneGeometry, SRGBColorSpace, Vector3, type Raycaster } from '@iwsdk/core';
import { OneEuroFilter } from '../ui/one-euro.js';
import { PALETTE as P, TEXT } from '../ui/palette.js';

import type { DepthDots } from './depth-dots.js';
import type { Display, Inspection } from './depth-inspection.js';
import type { DepthView } from './depth-decode.js';
import type { LockedLine } from './line-room.js';

export type DockButton = 'undo' | 'done' | Display | 'snapshot';
const modes = ['walls', 'raw', 'both', 'snapshot'] as const;
/** In the app's panel units; 440 of them are 22 cm. */
const W = 440, MAP = 156, H = 196 + MAP, METERS = 0.22 / W, PX = 3;
const BUTTONS: { id: DockButton; x: number; icon: string[] }[] = [
  { id: 'undo', x: 12, icon: ['M9 14 4 9l5-5', 'M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5a5.5 5.5 0 0 1-5.5 5.5H11'] },
  { id: 'done', x: 223, icon: ['M20 6 9 17l-5-5'] },
];
const BW = 205, BH = 48, BY = 82;

export interface DockLook { action: 'Set end' | 'Cancel' | 'Done' | 'Resume'; title: string; count: string; status: string; undo: string; canUndo: boolean; over: DockButton | null; pressed: DockButton | null }

export class WristDock {
  readonly mesh: Mesh<PlaneGeometry, MeshBasicMaterial>;
  private readonly canvas = document.createElement('canvas');
  private readonly texture: CanvasTexture;
  private readonly filters = [0, 1, 2].map(() => new OneEuroFilter());
  private readonly at = new Vector3();
  private readonly toward = new Vector3();
  private inspecting = false;
  private sliceAt = 0;
  private drawn = '';
  private open = false;
  private alpha = 0;

  constructor(order: number) {
    this.canvas.width = W * PX; this.canvas.height = H * PX;
    this.texture = new CanvasTexture(this.canvas);
    this.texture.colorSpace = SRGBColorSpace; this.texture.minFilter = LinearMipmapLinearFilter; this.texture.anisotropy = 4;
    this.mesh = new Mesh(new PlaneGeometry(W * METERS, H * METERS), new MeshBasicMaterial({ map: this.texture, transparent: true, depthTest: false, depthWrite: false, toneMapped: false }));
    this.mesh.renderOrder = order; this.mesh.visible = false;
  }

  /** Above the wrist when it is raised into view, or low in front of you when there is none (`wrist` null). */
  place(wrist: Vector3 | null, head: Vector3, forward: Vector3, dt: number, still: boolean): void {
    if (wrist) {
      this.toward.copy(wrist).setY(wrist.y + 0.14).sub(head).normalize();
      const deg = Math.acos(Math.min(1, Math.max(-1, forward.dot(this.toward)))) * 180 / Math.PI;
      this.open = this.open ? deg < 55 : deg < 40;
      this.at.copy(wrist).setY(wrist.y + 0.035 + H * METERS / 2 + 0.03);
    } else {
      this.open = true;
      this.toward.set(forward.x, 0, forward.z).normalize();
      this.at.copy(head).addScaledVector(this.toward, 0.65).setY(head.y - 0.42);
    }
    const p = this.mesh.position, set = [this.at.x, this.at.y, this.at.z];
    if (this.alpha < 0.02) p.fromArray(this.filters.map((f, i) => f.reset(set[i]!)));
    else if (still) this.filters.forEach((f, i) => f.hold(set[i]!));
    else p.fromArray(this.filters.map((f, i) => f.update(set[i]!, dt)));
    this.mesh.lookAt(head.x, head.y - 0.15, head.z);
    this.alpha += ((this.open ? 1 : 0) - this.alpha) * (1 - Math.exp(-dt * 18));
    this.mesh.material.opacity = this.alpha;
    this.mesh.scale.setScalar(0.96 + 0.04 * this.alpha);
    this.mesh.visible = this.alpha > 0.02;
  }

  get isOpen(): boolean { return this.open; }

  /** Where a ray meets it, and the button there. */
  hit(ray: Raycaster): { t: number; id: DockButton | null } | null {
    if (!this.open || !this.mesh.visible) return null;
    const hit = ray.intersectObject(this.mesh)[0];
    if (!hit?.uv) return null;
    const x = hit.uv.x * W, y = (1 - hit.uv.y) * H - MAP;
    if (y < 0 && !this.inspecting) return null;
    if (y >= 136 && y <= 184 && x >= 12 && x < 428) {
      const id = modes[Math.floor((x-12)/104)];
      return { t: hit.distance, id: id === 'snapshot' && !this.inspecting ? null : id };
    }
    return { t: hit.distance, id: y > BY - 6 && y < BY + BH + 8 ? BUTTONS.find((b) => x >= b.x - 3 && x <= b.x + BW + 3)?.id ?? null : null };
  }

  dispose() {
    this.mesh.removeFromParent();
    this.texture.dispose();
    this.mesh.material.dispose();
    this.mesh.geometry.dispose();
  }

  draw(s: DockLook, state: Inspection, dots: DepthDots | null, view: DepthView | null, wall: LockedLine | null, now: number): void {
    if (!this.mesh.visible) return;
    this.inspecting = state.display !== 'walls';
    const key = JSON.stringify(s) + state.display + state.mode;
    if (this.inspecting && now >= this.sliceAt) {
      this.drawn = '';
      this.sliceAt = now + 250;
    }
    if (key === this.drawn) return;
    this.drawn = key;
    const c = this.canvas.getContext('2d')!;
    c.setTransform(PX, 0, 0, PX, 0, 0);
    c.clearRect(0, 0, W, H);
    c.translate(0,MAP);
    const box = (x: number, y: number, w: number, h: number, r: number, fill: string) => { c.beginPath(); c.roundRect(x, y, w, h, r); c.fillStyle = fill; c.fill(); };
    const text = (t: string, x: number, y: number, size: number, weight: number, fill: string, align: CanvasTextAlign = 'left', max?: number) => {
      c.font = `${weight} ${size}px system-ui, sans-serif`; c.fillStyle = fill; c.textAlign = align; c.textBaseline = 'middle'; c.fillText(t, x, y, max);
    };
    box(0, 0, W, H-MAP, 24, P.onPrimary);
    for (let i=0; i<modes.length; i++) {
      const id = modes[i], x = 12 + i*104;
      const off = id === 'snapshot' && !this.inspecting;
      const active = id === state.display;
      const title = id === 'snapshot' ? state.action : id === 'walls' ? 'Walls' : id === 'raw' ? 'Raw' : 'Both';
      box(x,136,100,48,22,off ? P.off : s.pressed === id ? P.pressed : s.over === id ? P.line : active ? P.accent : P.button);
      text(title,x+50,160,TEXT.body,600,off ? P.offText : active && s.over !== id ? P.onPrimary : P.ink,'center');
    }
    if (this.inspecting && dots) {
      box(0,-MAP,W,MAP-5,18,P.inset);
      c.save(); c.translate(0,-MAP);
      const ref = state.reference ?? view;
      if (ref) {
        c.save();
        drawSlice(c,ref,dots,state.display === 'both' ? wall : null);
        c.restore();
      }
      text('Top view  /  1.60 m high',14,16,TEXT.small,600,P.ink);
      text(state.mode === 'frozen' ? 'Frozen' : state.mode === 'compare' ? 'Live vs frozen' : wall && state.display === 'both' ? 'Live vs wall' : 'Live',W-14,16,TEXT.small,600,P.busy,'right');
      c.restore();
    }
    text(s.title, 20, 26, TEXT.title, 700, P.ink);
    text(s.count, W - 20, 27, TEXT.small, 500, P.muted, 'right');
    text(s.status, 20, 54, TEXT.small, 400, P.muted, 'left', W - 40);
    for (const b of BUTTONS) {
      const main = b.id === 'done', off = b.id === 'undo' && !s.canUndo, over = s.over === b.id, down = s.pressed === b.id;
      const back = off ? P.off : main ? (down ? P.primaryPressed : over ? P.primaryHover : '#e9e9e9') : down ? P.pressed : over ? P.line : P.button;
      const ink = off ? P.offText : main ? P.onPrimary : P.ink, label = main ? s.action : s.undo;
      box(b.x, BY, BW, BH, BH / 2, back);
      c.font = `600 ${TEXT.body}px system-ui, sans-serif`;
      const w = c.measureText(label).width, x = b.x + (BW - w - 30) / 2;
      c.save(); c.translate(x, BY + BH / 2 - 11); c.scale(22 / 24, 22 / 24);
      c.strokeStyle = ink; c.lineWidth = 2.2; c.lineCap = c.lineJoin = 'round';
      for (const d of b.icon) c.stroke(new Path2D(d));
      c.restore();
      text(label, x + 30, BY + BH / 2 + 1, TEXT.body, 600, ink);
    }
    this.texture.needsUpdate = true;
  }
}


/** A 10 cm horizontal cut, centered on the inspected wall or facing
 * into the saved camera's field of view. Same scale on both axes. */
function drawSlice(c: CanvasRenderingContext2D, ref: DepthView, dots: DepthDots, wall: LockedLine | null) {
  const m = ref.pose, length = Math.hypot(m[8],m[10]);
  const nx = wall ? wall.n[0] : length > .01 ? m[8]/length : 0;
  const nz = wall ? wall.n[1] : length > .01 ? m[10]/length : 1;
  // Keep the observed surface in the slice even across a large room.
  const center = ref.depth[Math.floor(ref.height/2)*ref.width + Math.floor(ref.width/2)];
  const reach = center > 0 ? center*length : 2;
  const ox = wall ? (wall.a[0]+wall.b[0])/2 : m[12]-nx*reach;
  const oz = wall ? (wall.a[1]+wall.b[1])/2 : m[14]-nz*reach;
  const span = wall ? Math.hypot(wall.a[0]-wall.b[0],wall.a[1]-wall.b[1]) : 0;
  const scale = Math.min(76,400/(span+.4));
  c.beginPath(); c.rect(8,30,W-16,MAP-40); c.clip();
  c.translate(W/2,90);
  c.fillStyle=P.line;
  for(let j=-6;j<=6;j++) {
    c.fillRect(j*scale/2,-60,.6,120); c.fillRect(-210,j*scale/2,420,.6);
  }
  if (wall) { c.fillStyle=P.accent; c.fillRect(-span*scale/2,-1,span*scale,2); }
  for(const layer of [dots.saved,dots.live]) {
    if (!layer.mesh.visible) continue;
    c.fillStyle=layer===dots.saved ? P.busy : P.ink;
    const xyz = layer.xyz, end = layer.mesh.geometry.drawRange.count*3;
    for (let i=0;i<end;i+=3) {
      if (Math.abs(xyz[i+1]-1.6)>.05) continue;
      const x=xyz[i]-ox,z=xyz[i+2]-oz;
      c.fillRect((x*nz-z*nx)*scale-.75,(x*nx+z*nz)*scale-.75,1.5,1.5);
    }
  }
}
