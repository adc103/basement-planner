import { settle } from '../core/edit-motion.js';
import { reducedMotion } from './motion-preference.js';
import { RENDER_ORDER } from '../plan/surface-style.js';
import { CanvasTexture, DoubleSide, Euler, Group, LinearMipmapLinearFilter, Mesh, MeshBasicMaterial, PlaneGeometry, Quaternion, Vector3, type Object3D } from '@iwsdk/core';

const WIDTH = 2048, HEIGHT = 112;
const MAX_PITCH = Math.PI * 25 / 180;
interface Slot {
  age: number;
  mesh: Mesh<PlaneGeometry, MeshBasicMaterial>;
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  texture: CanvasTexture;
  text: string;
  width: number;
  pixelHeight: number;
  maxWidthPx: number;
  height: number;
}

/** Smooth, bounded readability boost in world meters. */
export function dimensionHUDScale(distance:number):number {
  const t=Math.max(0,Math.min(1,(distance-1.5)/4.5));
  return 1+1.2*t*t*(3-2*t);
}

/** Fixed-capacity live measurements. No canvas, texture, geometry or material is created by show/clear. */
export class DimensionHUD {
  readonly root = new Group();
  private readonly slots: Slot[] = [];
  private readonly lines: string[] = [];
  readonly capacity: number;
  private readonly viewer=new Vector3();
  private readonly direction = new Vector3();
  private readonly angles = new Euler(0, 0, 0, 'YXZ');
  private readonly inverseRootRotation = new Quaternion();
  constructor(capacity = 8, doc: Document = document, wrappedSlot = -1) {
    this.capacity = capacity;
    this.root.name = 'DimensionHUD';
    for (let i = 0; i < capacity; i++) {
      const canvas = doc.createElement('canvas');
      canvas.width = WIDTH;
      canvas.height = i === wrappedSlot ? 480 : HEIGHT;
      const ctx = canvas.getContext('2d')!;
      const texture = new CanvasTexture(canvas);
      texture.minFilter = LinearMipmapLinearFilter;
      texture.generateMipmaps = true;
      texture.anisotropy = 4;
      const mesh = new Mesh(new PlaneGeometry(1, 1), new MeshBasicMaterial({
        map: texture, transparent: true, depthTest: false, depthWrite: false, toneMapped: false, side: DoubleSide,
      }));
      mesh.name = 'DimensionHUD-' + i;
      mesh.renderOrder = RENDER_ORDER.dimensionHud;
      mesh.frustumCulled = false;
      mesh.visible = false;
      this.root.add(mesh);
      this.slots.push({ age: 0, mesh, canvas, ctx, texture, text: '', width: canvas.width, pixelHeight: HEIGHT, maxWidthPx: 0, height: .065 });
    }
  }
  show(index: number, text: string, pos: Pick<Vector3, 'x'|'y'|'z'>, height = 0.065, maxWidth = Infinity): void {
    const slot = this.slots[index];
    if (!slot) return;
    const { mesh, canvas, ctx, texture } = slot;
    const wrapped = canvas.height > HEIGHT;
    const lineHeight = wrapped ? 112 : HEIGHT;
    const padding = wrapped ? 52 : 40;
    const maxWidthPx = Math.max(2 * padding + 80, Math.min(canvas.width, Math.floor(maxWidth * lineHeight / height)));
    if (slot.text !== text || slot.maxWidthPx !== maxWidthPx) {
      slot.text = text;
      slot.maxWidthPx = maxWidthPx;
      const fontSize = wrapped ? 70 : 60;
      const available = maxWidthPx - 2 * padding;
      ctx.font = `600 ${fontSize}px system-ui, sans-serif`;
      const lines = this.lines;
      lines.length = 0;
      if (wrapped) wrapHUDText(ctx, text, maxWidthPx - 2 * padding, lines);
      else {
        lines.push(text);
        const measured = ctx.measureText(text).width;
        if (measured > available) ctx.font = `600 ${fontSize * available / measured}px system-ui, sans-serif`;
      }
      const count = Math.min(lines.length, Math.floor(canvas.height / lineHeight));
      if (count < lines.length) {
        let last = lines[count - 1]!;
        while (last && ctx.measureText(last + '…').width > maxWidthPx - 2 * padding) last = last.slice(0, -1);
        lines[count - 1] = last + '…';
      }
      let longest = 0;
      for (let i = 0; i < count; i++) longest = Math.max(longest, ctx.measureText(lines[i]!).width);
      slot.width = Math.min(maxWidthPx, Math.ceil(longest) + 2 * padding);
      slot.pixelHeight = count * lineHeight;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.beginPath();
      ctx.roundRect(2, 2, slot.width - 4, slot.pixelHeight - 4, 32);
      ctx.fillStyle = 'rgba(14,34,33,0.95)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(163,230,209,0.58)';
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.fillStyle = '#f5fffa';
      ctx.textBaseline = 'middle';
      for (let i = 0; i < count; i++) {
        ctx.fillText(lines[i]!, padding, (i + .5) * lineHeight + 2);
      }
      // Canvas rows start at the top; texture UVs start at the bottom.
      texture.repeat.set(slot.width / canvas.width, slot.pixelHeight / canvas.height);
      texture.offset.y = 1 - texture.repeat.y;
      texture.needsUpdate = true;
    }
    mesh.position.set(pos.x, pos.y, pos.z);
    slot.height = height * slot.pixelHeight / lineHeight;
    mesh.scale.set(slot.height * slot.width / slot.pixelHeight, slot.height, 1);
    mesh.visible = true;
  }
  /** Re-evaluate visible labels even when their text and anchors have not changed.
   * The scratch vectors and each mesh's original height are reused. */
  updateScale(head: Object3D, dt?: number): void {
    // The AI and measurement previews drive their own opacity. Only tool
    // labels and wrist hints opt in. A changing value never restarts the fade.
    const animate = dt !== undefined && dt > 0 && !reducedMotion();
    head.getWorldPosition(this.viewer);
    this.root.getWorldQuaternion(this.inverseRootRotation).invert();
    for (const slot of this.slots) {
      if (!slot.mesh.visible) {
        slot.age = 0;
        continue;
      }
      if (dt !== undefined) {
        slot.age = animate ? Math.min(.12, slot.age + dt) : .12;
        slot.mesh.material.opacity = .55 + .45 * settle(slot.age, .12);
      }
      slot.mesh.getWorldPosition(this.direction);
      this.direction.subVectors(this.viewer, this.direction);
      const horizontal = Math.hypot(this.direction.x, this.direction.z);
      const pitch = Math.atan2(-this.direction.y, horizontal);
      const yaw = Math.atan2(this.direction.x, this.direction.z);
      this.angles.set(Math.max(-MAX_PITCH, Math.min(MAX_PITCH, pitch)), yaw, 0);
      slot.mesh.quaternion.setFromEuler(this.angles).premultiply(this.inverseRootRotation);
      const height = slot.height * dimensionHUDScale(this.direction.length());
      slot.mesh.scale.set(height * slot.width / slot.pixelHeight, height, 1);
    }
  }
  setOpacity(index:number,opacity:number):void{const slot=this.slots[index];if(slot)slot.mesh.material.opacity=opacity;}
  hide(index:number):void { const slot=this.slots[index];if(slot)slot.mesh.visible=false; }
  clearFrom(count: number): void {
    for (let i = Math.max(0, count); i < this.slots.length; i++) this.slots[i].mesh.visible = false;
  }
  get visibleCount(): number {
    let n = 0;
    for (const slot of this.slots) if (slot.mesh.visible) n++;
    return n;
  }
  dispose(): void {
    for (const slot of this.slots) {
      slot.texture.dispose();
      slot.mesh.material.dispose();
      slot.mesh.geometry.dispose();
      slot.mesh.removeFromParent();
    }
    this.slots.length = 0;
  }
}

function wrapHUDText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number, lines: string[]): void {
  let line = '';
  for (let start = 0; start < text.length;) {
    if (text.charCodeAt(start) <= 32) { start++; continue; }
    let end = start + 1;
    while (end < text.length && text.charCodeAt(end) > 32) end++;
    const word = text.slice(start, end);
    start = end;
    const joined = line ? line + ' ' + word : word;
    if (ctx.measureText(joined).width <= maxWidth) {
      line = joined;
      continue;
    }
    if (line) lines.push(line);
    line = '';
    // Break long, unspaced values as well as ordinary text.
    for (const char of word) {
      if (line && ctx.measureText(line + char).width > maxWidth) {
        lines.push(line);
        line = '';
      }
      line += char;
    }
  }
  lines.push(line);
}
