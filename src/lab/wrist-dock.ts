/** The app's wrist menu, for this page: the same colors, sizes and place above the left wrist, with two buttons. */
import { CanvasTexture, LinearMipmapLinearFilter, Mesh, MeshBasicMaterial, PlaneGeometry, SRGBColorSpace, Vector3, type Raycaster } from '@iwsdk/core';
import { OneEuroFilter } from '../ui/one-euro.js';
import { PALETTE as P, TEXT } from '../ui/palette.js';

export type DockButton = 'undo' | 'done';
/** In the app's panel units; 440 of them are 22 cm. */
const W = 440, H = 142, METERS = 0.22 / W, PX = 3;
const BUTTONS: { id: DockButton; x: number; icon: string[] }[] = [
  { id: 'undo', x: 12, icon: ['M9 14 4 9l5-5', 'M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5a5.5 5.5 0 0 1-5.5 5.5H11'] },
  { id: 'done', x: 223, icon: ['M20 6 9 17l-5-5'] },
];
const BW = 205, BH = 48, BY = H - 12 - BH;

export interface DockLook { action: 'Set end' | 'Cancel' | 'Done'; title: string; count: string; status: string; undo: string; canUndo: boolean; over: DockButton | null; pressed: DockButton | null }

export class WristDock {
  readonly mesh: Mesh<PlaneGeometry, MeshBasicMaterial>;
  private readonly canvas = document.createElement('canvas');
  private readonly texture: CanvasTexture;
  private readonly filters = [0, 1, 2].map(() => new OneEuroFilter());
  private readonly at = new Vector3();
  private readonly toward = new Vector3();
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
    const x = hit.uv.x * W, y = (1 - hit.uv.y) * H;
    return { t: hit.distance, id: y > BY - 6 && y < BY + BH + 8 ? BUTTONS.find((b) => x >= b.x - 3 && x <= b.x + BW + 3)?.id ?? null : null };
  }

  draw(s: DockLook): void {
    const key = JSON.stringify(s);
    if (key === this.drawn) return;
    this.drawn = key;
    const c = this.canvas.getContext('2d')!;
    c.setTransform(PX, 0, 0, PX, 0, 0);
    c.clearRect(0, 0, W, H);
    const box = (x: number, y: number, w: number, h: number, r: number, fill: string) => { c.beginPath(); c.roundRect(x, y, w, h, r); c.fillStyle = fill; c.fill(); };
    const text = (t: string, x: number, y: number, size: number, weight: number, fill: string, align: CanvasTextAlign = 'left', max?: number) => {
      c.font = `${weight} ${size}px system-ui, sans-serif`; c.fillStyle = fill; c.textAlign = align; c.textBaseline = 'middle'; c.fillText(t, x, y, max);
    };
    box(0, 0, W, H, 24, P.onPrimary);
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
