import { CanvasTexture, LinearFilter, Sprite, SpriteMaterial } from '@iwsdk/core';

const PX_PER_M = 900;

/**
 * A small always-readable text label (dark pill, light text) for lengths in
 * the scene. Cheap enough for dozens; call `dispose` when replacing it.
 */
export function makeTextSprite(text: string, heightM = 0.045): Sprite {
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
  const sprite = new Sprite(new SpriteMaterial({ map: texture, depthTest: false, transparent: true }));
  // After the walls (-10) so labels show through them, before UI panels (0) so they never cover the menu.
  sprite.renderOrder = -5;
  const scale = heightM / h;
  sprite.scale.set(w * scale, heightM, 1);
  sprite.userData.pxPerM = PX_PER_M;
  return sprite;
}

export function disposeTextSprite(sprite: Sprite): void {
  sprite.material.map?.dispose();
  sprite.material.dispose();
  sprite.removeFromParent();
}
