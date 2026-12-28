import { appContext } from '../app/context.js';
import { worldToPlan } from '../core/alignment.js';
import { roomSight } from '../plan/wall-sight.js';
import { RENDER_ORDER } from '../plan/surface-style.js';
import { CanvasTexture, LinearFilter, Sprite, SpriteMaterial, Vector3 } from '@iwsdk/core';

const PX_PER_M = 900;

/**
 * A small always-readable text label (dark pill, light text) for lengths in
 * the scene. Cheap enough for dozens; call `disposeTextSprite` when done.
 *
 * Static committed scene labels keep their canvas, GPU texture and material
 * for reuse after a plan edit. Live dimensions and wrist hints use DimensionHUD.
 */
const FONT = '600 48px system-ui, sans-serif';
const H_PX = 72;
/** Canvas widths come in steps of this, so a label can change text without a new texture, px. */
const W_STEP = 256;
const POOL_MAX = 48;
const pools: Record<'readable' | 'hint', Sprite[]> = { readable: [], hint: [] };
let measure: CanvasRenderingContext2D | null = null;

/** Labels made and reused (for tests and the debug report). */
export const textSpriteWork = { created: 0, reused: 0, redrawn: 0, textures: 0 };

function textWidth(text: string): number {
  measure ??= document.createElement('canvas').getContext('2d')!;
  measure.font = FONT;
  return Math.ceil(measure.measureText(text).width) + 40;
}

/** A canvas-backed texture at least `w` px wide (whole steps). */
function newTexture(w: number): CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(W_STEP, Math.ceil(w / W_STEP) * W_STEP);
  canvas.height = H_PX;
  const texture = new CanvasTexture(canvas);
  texture.minFilter = LinearFilter;
  textSpriteWork.textures++;
  return texture;
}

/** Draw `text` into the sprite's own canvas (a wider one only if it no longer fits) and size the sprite. */
function draw(sprite: Sprite, text: string, heightM: number): void {
  const w = textWidth(text);
  const mat = sprite.material;
  let texture = mat.map as CanvasTexture | null;
  let canvas = texture?.image as HTMLCanvasElement | undefined;
  if (!texture || !canvas || canvas.width < w) {
    // Rare: a longer label than this canvas holds. A new texture of the next step.
    texture?.dispose();
    texture = newTexture(w);
    canvas = texture.image as HTMLCanvasElement;
    mat.map = texture;
    mat.needsUpdate = true;
  }
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, canvas.width, H_PX);
  ctx.font = FONT;
  ctx.fillStyle = 'rgba(17,18,20,0.88)';
  ctx.beginPath();
  ctx.roundRect(0, 0, w, H_PX, 30);
  ctx.fill();
  ctx.fillStyle = '#fafaf7';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 20, H_PX / 2 + 2);
  // Only the drawn part of the canvas shows.
  texture.repeat.set(w / canvas.width, 1);
  texture.offset.set(0, 0);
  texture.needsUpdate = true;
  const scale = heightM / H_PX;
  sprite.scale.set(w * scale, heightM, 1);
  sprite.userData.base = { x: w * scale, y: heightM };
  sprite.userData.text = text;
  sprite.userData.heightM = heightM;
}

export function makeTextSprite(text: string, heightM = 0.045, readable = true): Sprite {
  const pool = pools[readable ? 'readable' : 'hint'];
  let sprite = pool.pop();
  if (sprite) {
    textSpriteWork.reused++;
    textSpriteWork.redrawn++;
    sprite.position.set(0, 0, 0);
    sprite.rotation.set(0, 0, 0);
    sprite.visible = true;
    sprite.name = '';
    sprite.userData = {};
  } else {
    textSpriteWork.created++;
    // Labels out in the room test depth, so a panel in front of one (the wrist
    // menu, the inspector) hides it; see-through walls write no depth, so they
    // never hide a label. Hints near your hand (not `readable`) always show.
    sprite = new Sprite(new SpriteMaterial({ map: newTexture(textWidth(text)), depthTest: readable, depthWrite: false, transparent: true }));
  }
  sprite.renderOrder = RENDER_ORDER.staticLabel;
  sprite.userData.pxPerM = PX_PER_M;
  sprite.userData.readable = readable;
  draw(sprite, text, heightM);
  if (readable) READABLE.add(sprite);
  return sprite;
}

/**
 * Labels out in the room (lengths, heights, room names) that should stay
 * readable from across a basement: the label system grows them with distance
 * so they keep about the size they have at arm's length.
 */
export const READABLE = new Set<Sprite>();

/** Scale every readable label for a viewer at `head` (meters). Grows past 1.2 m, up to 4x. */
export function scaleReadable(head: { x: number; y: number; z: number }): void {
  for (const s of READABLE) {
    if (!s.parent) continue;
    const p = s.getWorldPosition(tmp);
    const dist = Math.hypot(p.x - head.x, p.y - head.y, p.z - head.z);
    const k = Math.min(4, Math.max(1, dist / 1.2));
    const b = s.userData.base as { x: number; y: number };
    s.scale.set(b.x * k, b.y * k, 1);
    // Labels across the basement (seen through ghost walls) fade out: the rooms around you keep theirs.
    // An owner dims its own label with userData.alpha (0-1).
    const fade = Math.min(1, Math.max(0, (FADE_OUT_M - dist) / (FADE_OUT_M - FADE_FROM_M)));
    // Walls hide it too (`userData.through`: how many it still shows behind, none unless its owner says).
    const from = roomSight.sight && worldToPlan(appContext().transform, p, spot);
    const goal = !from || roomSight.sight!.clear(roomSight.head, from.x, from.y, (s.userData.through as number | undefined) ?? 0) ? 1 : 0;
    const now = (s.userData.inSight as number | undefined) ?? goal;
    const seen = s.userData.inSight = now + Math.max(-.12, Math.min(.12, goal - now));
    s.material.opacity = fade * seen * ((s.userData.alpha as number | undefined) ?? 1);
  }
  declutter(head);
}
/** Labels start fading this far from you (metres) and are gone at FADE_OUT_M. */
const FADE_FROM_M = 6;
const FADE_OUT_M = 8;
const tmp = new Vector3();
const spot = { x: 0, y: 0 };

/**
 * Labels that would cover each other as seen from `head` (a measurement in
 * front of a room's name, say): the farther one steps up by its own height
 * until it is clear (at most 3 steps). Works in angles from the eye, so it
 * holds as you move; a label its owner moves starts again from there.
 */
type Box = { az: number; el: number; hw: number; hh: number };
const boxes: Box[] = [];
const order: Sprite[] = [];
function declutter(head: { x: number; y: number; z: number }): void {
  order.length = 0;
  for (const s of READABLE) {
    if (!s.parent || !s.visible || s.material.opacity < 0.05) continue;
    // Where its owner put it (our last nudge is undone first).
    const nudge = (s.userData.nudge as number | undefined) ?? 0;
    if (s.userData.nudgedY !== undefined && s.position.y !== s.userData.nudgedY) s.userData.nudge = 0;
    else if (nudge) s.position.y -= nudge;
    s.userData.nudge = 0;
    order.push(s);
  }
  if (order.length < 2) {
    for (const s of order) s.userData.nudgedY = s.position.y;
    return;
  }
  const d = (s: Sprite) => {
    const p = s.getWorldPosition(tmp);
    return Math.hypot(p.x - head.x, p.y - head.y, p.z - head.z);
  };
  // Nearest first: the one in front keeps its place.
  order.sort((a, b) => d(a) - d(b));
  let used = 0;
  for (const s of order) {
    let placed = false;
    for (let step = 0; step < 4 && !placed; step++) {
      const p = s.getWorldPosition(tmp);
      const dx = p.x - head.x;
      const dy = p.y - head.y;
      const dz = p.z - head.z;
      const flat = Math.hypot(dx, dz);
      const dist = Math.max(0.05, Math.hypot(flat, dy));
      const box = (boxes[used] ??= { az: 0, el: 0, hw: 0, hh: 0 });
      box.az = Math.atan2(dx, -dz);
      box.el = Math.atan2(dy, flat);
      box.hw = s.scale.x / 2 / dist;
      box.hh = s.scale.y / 2 / dist;
      let hit = false;
      for (let i = 0; i < used && !hit; i++) {
        const o = boxes[i];
        let daz = Math.abs(box.az - o.az);
        if (daz > Math.PI) daz = 2 * Math.PI - daz;
        hit = daz < box.hw + o.hw && Math.abs(box.el - o.el) < box.hh + o.hh;
      }
      if (!hit || step === 3) {
        placed = true;
        used++;
      } else {
        s.position.y += s.scale.y * 1.15;
        s.userData.nudge = ((s.userData.nudge as number) ?? 0) + s.scale.y * 1.15;
      }
    }
    s.userData.nudgedY = s.position.y;
  }
}

/** Done with a label: it goes back to the pool (kept on the GPU for the next one), or is freed once the pool is full. */
export function disposeTextSprite(sprite: Sprite): void {
  READABLE.delete(sprite);
  sprite.removeFromParent();
  const pool = pools[sprite.userData.readable === false ? 'hint' : 'readable'];
  if (pool.length < POOL_MAX && !pool.includes(sprite)) {
    pool.push(sprite);
    return;
  }
  if (pool.includes(sprite)) return;
  sprite.material.map?.dispose();
  sprite.material.dispose();
}
