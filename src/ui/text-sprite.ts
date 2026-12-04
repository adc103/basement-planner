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
  const sprite = new Sprite(new SpriteMaterial({ map: texture, depthTest: false, depthWrite: false, transparent: true }));
  // After the walls (-10) so labels show through them, before UI panels (0) so they never cover the menu.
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
}
const tmp = new Vector3();

export function disposeTextSprite(sprite: Sprite): void {
  READABLE.delete(sprite);
  sprite.material.map?.dispose();
  sprite.material.dispose();
  sprite.removeFromParent();
}
