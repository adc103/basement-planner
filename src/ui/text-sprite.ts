import { CanvasTexture, LinearFilter, Sprite, SpriteMaterial, Vector3 } from '@iwsdk/core';

const PX_PER_M = 900;

/**
 * A small always-readable text label (dark pill, light text) for lengths in
 * the scene. Cheap enough for dozens; call `dispose` when replacing it.
 */
export function makeTextSprite(text: string, heightM = 0.045, readable = true): Sprite {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d')!;
  const font = '600 48px system-ui, sans-serif';
  ctx.font = font;
  const w = Math.ceil(ctx.measureText(text).width) + 40;
  const h = 72;
  canvas.width = w;
  canvas.height = h;
  ctx.font = font;
  ctx.fillStyle = 'rgba(17,18,20,0.88)';
  ctx.beginPath();
  ctx.roundRect(0, 0, w, h, 30);
  ctx.fill();
  ctx.fillStyle = '#fafaf7';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 20, h / 2 + 2);
  const texture = new CanvasTexture(canvas);
  texture.minFilter = LinearFilter;
  // Labels out in the room test depth, so a panel in front of one (the wrist
  // menu, the inspector) hides it; see-through walls write no depth, so they
  // never hide a label. Hints near your hand (not `readable`) always show.
  const sprite = new Sprite(new SpriteMaterial({ map: texture, depthTest: readable, depthWrite: false, transparent: true }));
  sprite.renderOrder = -5;
  const scale = heightM / h;
  sprite.scale.set(w * scale, heightM, 1);
  sprite.userData.pxPerM = PX_PER_M;
  sprite.userData.base = { x: w * scale, y: heightM };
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
    const k = Math.min(4, Math.max(1, Math.hypot(p.x - head.x, p.y - head.y, p.z - head.z) / 1.2));
    const b = s.userData.base as { x: number; y: number };
    s.scale.set(b.x * k, b.y * k, 1);
  }
  declutter(head);
}
const tmp = new Vector3();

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
    if (!s.parent || !s.visible) continue;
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

export function disposeTextSprite(sprite: Sprite): void {
  READABLE.delete(sprite);
  sprite.material.map?.dispose();
  sprite.material.dispose();
  sprite.removeFromParent();
}
