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
  readonly capacity: number;
  private readonly viewer=new Vector3();
  private readonly labelWorld=new Vector3();
  constructor(capacity = 8, doc: Document = document) {
    this.capacity = capacity;
    this.root.name = 'DimensionHUD';
    for (let i = 0; i < capacity; i++) {
      const canvas = doc.createElement('canvas');
      canvas.width = WIDTH; canvas.height = HEIGHT;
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
      this.slots.push({ sprite, canvas, ctx, texture, text: '', width: WIDTH, height: .065 });
    }
  }
  show(index: number, text: string, pos: Pick<Vector3, 'x'|'y'|'z'>, height = 0.065): void {
    const slot = this.slots[index];
    if (!slot) return;
    const { sprite, ctx, texture } = slot;
    if (slot.text !== text) {
      slot.text = text;
      ctx.font = FONT;
      slot.width = Math.min(WIDTH, Math.ceil(ctx.measureText(text).width) + 48);
      ctx.clearRect(0, 0, WIDTH, HEIGHT);
      ctx.beginPath();
      ctx.roundRect(2, 2, slot.width - 4, HEIGHT - 4, 32);
      ctx.fillStyle = 'rgba(24,26,31,0.92)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(220,230,245,0.55)';
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.fillStyle = '#ffffff';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, 24, HEIGHT / 2 + 2, slot.width - 48);
      texture.repeat.set(slot.width / WIDTH, 1);
      texture.needsUpdate = true;
    }
    sprite.position.set(pos.x, pos.y, pos.z);
    slot.height=height;
    sprite.scale.set(height * slot.width / HEIGHT, height, 1);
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
      slot.sprite.scale.set(height*slot.width/HEIGHT,height,1);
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
