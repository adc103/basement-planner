import { RENDER_ORDER } from '../plan/surface-style.js';
import { CanvasTexture, Group, LinearFilter, Sprite, SpriteMaterial, Vector3, type Object3D } from '@iwsdk/core';

const WIDTH = 1536, HEIGHT = 96;
const FONT = '600 58px system-ui, sans-serif';
interface Slot {
  sprite: Sprite;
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
  private readonly labelWorld=new Vector3();
  constructor(capacity = 8, doc: Document = document, wrappedSlot = -1) {
    this.capacity = capacity;
    this.root.name = 'DimensionHUD';
    for (let i = 0; i < capacity; i++) {
      const canvas = doc.createElement('canvas');
      canvas.width = i === wrappedSlot ? 2048 : WIDTH;
      canvas.height = i === wrappedSlot ? 480 : HEIGHT;
      const ctx = canvas.getContext('2d')!;
      const texture = new CanvasTexture(canvas);
      texture.minFilter = LinearFilter;
      texture.generateMipmaps = false;
      const sprite = new Sprite(new SpriteMaterial({ map: texture, transparent: true, depthTest: false, depthWrite: false }));
      sprite.name = 'DimensionHUD-' + i;
      sprite.renderOrder = RENDER_ORDER.dimensionHud;
      sprite.frustumCulled = false;
      sprite.visible = false;
      this.root.add(sprite);
      this.slots.push({ sprite, canvas, ctx, texture, text: '', width: canvas.width, pixelHeight: HEIGHT, maxWidthPx: 0, height: .065 });
    }
  }
  show(index: number, text: string, pos: Pick<Vector3, 'x'|'y'|'z'>, height = 0.065, maxWidth = Infinity): void {
    const slot = this.slots[index];
    if (!slot) return;
    const { sprite, canvas, ctx, texture } = slot;
    const wrapped = canvas.height > HEIGHT;
    const lineHeight = wrapped ? 108 : HEIGHT;
    const padding = wrapped ? 44 : 24;
    const maxWidthPx = Math.max(2 * padding + 80, Math.min(canvas.width, Math.floor(maxWidth * lineHeight / height)));
    if (slot.text !== text || slot.maxWidthPx !== maxWidthPx) {
      slot.text = text;
      slot.maxWidthPx = maxWidthPx;
      ctx.font = wrapped ? '600 72px system-ui, sans-serif' : FONT;
      const lines = this.lines;
      lines.length = 0;
      if (wrapped) wrapHUDText(ctx, text, maxWidthPx - 2 * padding, lines);
      else lines.push(text);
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
      ctx.fillStyle = 'rgba(24,26,31,0.92)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(220,230,245,0.55)';
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.fillStyle = '#ffffff';
      ctx.textBaseline = 'middle';
      for (let i = 0; i < count; i++) {
        ctx.fillText(lines[i]!, padding, (i + .5) * lineHeight + 2, slot.width - 2 * padding);
      }
      // Canvas rows start at the top; texture UVs start at the bottom.
      texture.repeat.set(slot.width / canvas.width, slot.pixelHeight / canvas.height);
      texture.offset.y = 1 - texture.repeat.y;
      texture.needsUpdate = true;
    }
    sprite.position.set(pos.x, pos.y, pos.z);
    slot.height = height * slot.pixelHeight / lineHeight;
    sprite.scale.set(slot.height * slot.width / slot.pixelHeight, slot.height, 1);
    sprite.visible = true;
  }
  /** Re-evaluate visible labels even when their text and anchors have not changed.
   * The scratch vectors and each sprite's original height are reused. */
  updateScale(head:Object3D):void {
    head.getWorldPosition(this.viewer);
    for(const slot of this.slots){
      if(!slot.sprite.visible)continue;
      slot.sprite.getWorldPosition(this.labelWorld);
      const height=slot.height*dimensionHUDScale(this.viewer.distanceTo(this.labelWorld));
      slot.sprite.scale.set(height*slot.width/slot.pixelHeight,height,1);
    }
  }
  setOpacity(index:number,opacity:number):void{const slot=this.slots[index];if(slot)slot.sprite.material.opacity=opacity;}
  hide(index:number):void { const slot=this.slots[index];if(slot)slot.sprite.visible=false; }
  clearFrom(count: number): void {
    for (let i = Math.max(0, count); i < this.slots.length; i++) this.slots[i].sprite.visible = false;
  }
  get visibleCount(): number {
    let n = 0;
    for (const slot of this.slots) if (slot.sprite.visible) n++;
    return n;
  }
  dispose(): void {
    for (const slot of this.slots) {
      slot.texture.dispose();
      slot.sprite.material.dispose();
      slot.sprite.removeFromParent();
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
