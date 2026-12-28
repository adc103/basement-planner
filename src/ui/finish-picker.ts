import { CanvasTexture, SRGBColorSpace, UIKit, type Object3D, type UIKitMLAsset } from '@iwsdk/core';
import { baseLook, canTurn, type Look, type LookGroup } from '../core/finishes.js';
import type { CustomMaterial } from '../core/materials.js';
import { synthesizeSwatch } from '../plan/procedural-materials.js';

const SLOTS = 9;
const TABS = 5;
const W = 126;
const H = 58;
/** The tab with the finishes made in Ask AI. */
const OWN = 'own';

/**
 * One set of finish buttons for floors and walls: a picture and a name each, grouped in tabs, with the
 * ones made in Ask AI in the last tab. It draws the buttons; the item panel decides what a press does.
 */
export class FinishPicker {
  private readonly slots: (Look | undefined)[] = [];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private readonly images: UIKit.Image<any>[] = [];
  private readonly swatches = new Map<string, CanvasTexture>();
  private readonly waiting: { slot: number; look: Look }[] = [];
  private readonly buttons = new Map<Object3D, number>();
  private groups: LookGroup[] = [];
  private tab = '';
  private owner = '';

  constructor(private readonly doc: UIKitMLAsset | undefined) {
    for (let i = 0; i < SLOTS; i++) {
      const button = doc?.getElementById(`fin-${i}`);
      if (button) this.buttons.set(button, i);
    }
  }

  /** The finish on a button under the pointer. */
  lookAt(node: Object3D | null | undefined): Look | undefined {
    for (; node; node = node.parent) {
      const i = this.buttons.get(node);
      if (i !== undefined) return this.slots[i];
    }
    return undefined;
  }
  look(slot: number): Look | undefined {
    return this.slots[slot];
  }
  openTab(index: number): void {
    this.tab = this.groups[index]?.id ?? this.tab;
  }

  /** owner: what is being finished; a new one opens on the tab holding its finish. */
  show(owner: string, library: LookGroup[], own: Look[], current: Look | undefined, words: { all: string; hint: string; locked: boolean; chosen: boolean; /** Leaving it plain can be used everywhere too. */ plain?: boolean }): void {
    // The newest nine of your own.
    this.groups = [...library, { id: OWN, label: 'Yours', looks: own.slice(-SLOTS) }];
    const picked = current && baseLook(current.id);
    const holds = (g: LookGroup) => g.looks.some((l) => l.id === picked);
    if (owner !== this.owner) {
      this.owner = owner;
      this.tab = (this.groups.find(holds) ?? this.groups[0]!).id;
    }
    const group = this.groups.find((g) => g.id === this.tab) ?? this.groups[0]!;
    for (let i = 0; i < TABS; i++) {
      const g = this.groups[i];
      this.set(`fin-tab-${i}`, { display: g ? 'flex' : 'none', variant: g === group ? 'primary' : 'secondary' });
      if (g) this.text(`fin-tab-${i}-label`, g.label);
    }
    this.waiting.length = 0;
    for (let i = 0; i < SLOTS; i++) {
      const look = group.looks[i];
      this.slots[i] = look;
      this.set(`fin-${i}`, { display: look ? 'flex' : 'none', variant: look && look.id === picked && words.chosen ? 'primary' : 'secondary', disabled: words.locked });
      if (!look) continue;
      this.text(`fin-${i}-label`, look.material.name);
      const ready = this.swatches.get(this.key(look.material));
      if (ready) this.paint(i, ready);
      else this.waiting.push({ slot: i, look });
    }
    this.text('fin-hint', group.id === OWN && !group.looks.length ? 'Finishes you make with Ask AI are kept here.' : words.hint);
    this.text('fin-all-label', words.all);
    const off = words.locked || !words.chosen;
    this.set('fin-turn', { display: current && canTurn(current.material) ? 'flex' : 'none', disabled: off });
    this.set('fin-all', { display: words.all ? 'flex' : 'none', disabled: words.locked || (!words.chosen && !words.plain) });
    this.set('fin-clear', { display: words.chosen ? 'flex' : 'none', disabled: words.locked });
  }

  hint(text: string): void {
    this.text('fin-hint', text);
  }

  /** Draws one waiting picture a frame. */
  update(): void {
    const next = this.waiting.shift();
    if (!next || typeof document === 'undefined') return;
    const { material } = next.look;
    const canvas = document.createElement('canvas');
    canvas.width = W * 2;
    canvas.height = H * 2;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const image = ctx.createImageData(canvas.width, canvas.height);
    image.data.set(synthesizeSwatch(material, canvas.width, canvas.height));
    ctx.putImageData(image, 0, 0);
    const texture = new CanvasTexture(canvas);
    texture.colorSpace = SRGBColorSpace;
    this.swatches.set(this.key(material), texture);
    this.paint(next.slot, texture);
  }

  dispose(): void {
    for (const image of this.images) {
      image?.removeFromParent();
      image?.dispose();
    }
    for (const texture of this.swatches.values()) texture.dispose();
    this.swatches.clear();
    this.buttons.clear();
  }

  private key(m: CustomMaterial): string {
    return JSON.stringify(m);
  }
  private paint(slot: number, texture: CanvasTexture): void {
    const image = this.images[slot];
    if (image) return image.setProperties({ src: texture });
    const holder = this.doc?.getElementById<UIKit.Container>(`fin-${slot}-swatch`);
    if (!holder) return;
    this.images[slot] = new UIKit.Image({ src: texture, width: W, height: H, borderRadius: 8, flexShrink: 0, pointerEvents: 'none' });
    this.images[slot]!.name = 'Finish picture';
    holder.add(this.images[slot]!);
  }
  private set(id: string, properties: Record<string, unknown>): void {
    this.doc?.getElementById(id)?.setProperties(properties as never);
  }
  private text(id: string, text: string): void {
    this.doc?.getElementById<UIKit.Text>(id)?.setProperties({ text });
  }
}
