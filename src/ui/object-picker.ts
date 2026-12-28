import { CanvasTexture, SRGBColorSpace, UIKit, type Object3D, type UIKitMLAsset } from '@iwsdk/core';
import { PICTURE_MODELS, resolveFixtureModel } from '../core/builtinModels.js';
import { OBJECT_GROUPS, OBJECT_PRESETS, OBJECT_SLOTS, ownPresets, type ObjectGroup, type ObjectPreset } from '../core/fixtures.js';
import type { Plan } from '../core/plan.js';
import { isScriptModel, type ProceduralModel } from '../core/proceduralModel.js';
import { compileFixtureModel, disposeFixtureModel } from '../plan/fixture-models.js';
import { preparedCommands, prepareModelScript } from '../plan/model-sandbox.js';
import { modelPicture } from './model-picture.js';

const W = 88;
const H = 52;

/** Longest name a button has room for; the caption above shows it whole. */
const fitName = (label: string): string => (label.length > 14 ? label.slice(0, 13).trimEnd() + '…' : label);

/**
 * Add > Object: one picture button for each thing you can place, in tabs, with the models made in Ask AI
 * in the last tab. It draws the buttons; the menu decides what a press does.
 */
export class ObjectPicker {
  group: ObjectGroup = 'living';
  private readonly slots: (ObjectPreset | undefined)[] = [];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private readonly images: UIKit.Image<any>[] = [];
  /** By model, so a changed one is drawn again. */
  private readonly pictures = new Map<string | ProceduralModel, CanvasTexture>();
  private readonly buttons = new Map<Object3D, number>();
  private readonly asked = new WeakSet<ProceduralModel>();
  private waiting: ObjectPreset[] = [];
  private models: Plan['models'] = {};

  constructor(private readonly doc: UIKitMLAsset | undefined) {
    for (let i = 0; i < OBJECT_SLOTS; i++) {
      const button = doc?.getElementById(`obj-${i}`);
      if (button) this.buttons.set(button, i);
    }
  }

  preset(slot: number): ObjectPreset | undefined {
    return this.slots[slot];
  }
  /** The item on the button under the pointer. */
  presetAt(node: Object3D | null | undefined): ObjectPreset | undefined {
    for (; node; node = node.parent) {
      const i = this.buttons.get(node);
      if (i !== undefined) return this.slots[i];
    }
    return undefined;
  }

  show(plan: Plan): void {
    this.models = plan.models;
    const list = this.group === 'yours' ? ownPresets(plan) : OBJECT_PRESETS.filter((p) => p.group === this.group);
    for (const group of OBJECT_GROUPS) this.set(`objects-${group}`, { variant: group === this.group ? 'primary' : 'secondary' });
    for (let i = 0; i < OBJECT_SLOTS; i++) {
      const preset = list[i];
      this.slots[i] = preset;
      this.set(`obj-${i}`, { display: preset ? 'flex' : 'none' });
      if (preset) this.doc?.getElementById<UIKit.Text>(`obj-${i}-label`)?.setProperties({ text: fitName(preset.label) });
      this.paint(i);
    }
    this.waiting = list.filter((p) => !this.pictures.has(this.key(p)));
  }
  /** The tab an item is in. */
  open(group: ObjectGroup): void {
    this.group = group;
  }

  /** Draws one waiting picture a frame. */
  update(): void {
    const preset = this.waiting.shift();
    if (!preset || typeof document === 'undefined') return;
    const model = this.model(preset);
    if (!model) return;
    const commands = isScriptModel(model) ? preparedCommands(model) : undefined;
    if (isScriptModel(model) && !commands) {
      if (this.asked.has(model)) return;
      this.asked.add(model);
      void prepareModelScript(model).then(() => { this.waiting.push(preset); }, () => undefined);
      return;
    }
    const finishes = compileFixtureModel(model, commands);
    const meshes = [...finishes.values()].map(({ geometry: g }) => ({
      positions: g.getAttribute('position').array, normals: g.getAttribute('normal').array,
      colors: g.getAttribute('color').array, styles: g.getAttribute('partStyle').array,
    }));
    const pixels = modelPicture(meshes, W * 2, H * 2);
    disposeFixtureModel(finishes);
    const canvas = document.createElement('canvas');
    canvas.width = W * 2;
    canvas.height = H * 2;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const image = ctx.createImageData(canvas.width, canvas.height);
    image.data.set(pixels);
    ctx.putImageData(image, 0, 0);
    const texture = new CanvasTexture(canvas);
    texture.colorSpace = SRGBColorSpace;
    this.pictures.set(this.key(preset), texture);
    const slot = this.slots.indexOf(preset);
    if (slot >= 0) this.paint(slot);
  }

  dispose(): void {
    for (const image of this.images) {
      image?.removeFromParent();
      image?.dispose();
    }
    for (const texture of this.pictures.values()) texture.dispose();
    this.pictures.clear();
    this.buttons.clear();
    this.waiting.length = 0;
  }

  private model(preset: ObjectPreset): ProceduralModel | undefined {
    return (preset.group === 'yours' && preset.assetId ? resolveFixtureModel(this.models, preset.assetId) : undefined) ??
      resolveFixtureModel({}, preset.id) ?? PICTURE_MODELS[preset.id];
  }
  private key(preset: ObjectPreset): string | ProceduralModel {
    return this.model(preset) ?? preset.id;
  }
  private paint(slot: number): void {
    const preset = this.slots[slot], texture = preset && this.pictures.get(this.key(preset));
    const image = this.images[slot];
    // Until its picture is drawn a button must not show the last tab's.
    if (image) return image.setProperties({ src: texture, visibility: texture ? 'visible' : 'hidden' } as never);
    const holder = this.doc?.getElementById<UIKit.Container>(`obj-${slot}-picture`);
    if (!holder || !texture) return;
    this.images[slot] = new UIKit.Image({ src: texture, width: W, height: H, flexShrink: 0, pointerEvents: 'none' });
    this.images[slot]!.name = 'Object picture';
    holder.add(this.images[slot]!);
  }
  private set(id: string, properties: Record<string, unknown>): void {
    this.doc?.getElementById(id)?.setProperties(properties as never);
  }
}
