import { CanvasTexture, SRGBColorSpace, UIKit, type UIKitMLAsset } from '@iwsdk/core';
import type { AIPhotoContext } from '../core/aiContext.js';

export const MAX_PHOTOS = 4;
export type WorkspacePhoto = { blob: Blob; context: AIPhotoContext; texture: CanvasTexture; image: UIKit.Image<any> };

/** A small owned texture, independent of the full-size JPEG sent to the provider. */
export async function makeWorkspacePhoto(blob: Blob, context: AIPhotoContext, signal: AbortSignal): Promise<WorkspacePhoto> {
  const url = URL.createObjectURL(blob);
  let texture: CanvasTexture | undefined;
  try {
    const source = document.createElement('img');
    source.src = url;
    await source.decode();
    signal.throwIfAborted();
    const canvas = document.createElement('canvas');
    canvas.width = 168; canvas.height = 104;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Photo preview unavailable.');
    const scale = Math.max(canvas.width / source.naturalWidth, canvas.height / source.naturalHeight);
    const w = source.naturalWidth * scale, h = source.naturalHeight * scale;
    ctx.drawImage(source, (canvas.width-w)/2, (canvas.height-h)/2, w, h);
    texture = new CanvasTexture(canvas);
    texture.colorSpace = SRGBColorSpace;
    const image = new UIKit.Image({ src: texture, width: 84, height: 52, borderRadius: 6, flexShrink: 0, pointerEvents: 'none' });
    image.name = 'AI photo thumbnail';
    return { blob, context, texture, image };
  } catch (error) {
    texture?.dispose();
    throw error;
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function disposeWorkspacePhoto(photo: WorkspacePhoto): void {
  photo.image.removeFromParent();
  photo.image.dispose();
  photo.texture.dispose();
}

export function paintWorkspacePhotos(doc: UIKitMLAsset | undefined, photos: readonly WorkspacePhoto[], busy: boolean): void {
  if (!doc) return;
  doc.getElementById('ai-photos')?.setProperties({ display: photos.length ? 'flex' : 'none' });
  doc.getElementById('ai-photo-add')?.setProperties({ display: photos.length && photos.length < MAX_PHOTOS ? 'flex' : 'none', disabled: busy });
  doc.getElementById('ai-look')?.setProperties({ disabled: busy || photos.length >= MAX_PHOTOS });
  doc.getElementById<UIKit.Text>('ai-look-label')?.setProperties({ text: photos.length ? `Camera (${photos.length}/4)` : 'Camera' });
  for (let i = 0; i < MAX_PHOTOS; i++) {
    const photo = photos[i];
    doc.getElementById('ai-photo-slot-' + i)?.setProperties({ display: photo ? 'flex' : 'none' });
    doc.getElementById('ai-photo-remove-' + i)?.setProperties({ disabled: busy });
    const slot = doc.getElementById<UIKit.Container>('ai-photo-thumb-' + i);
    if (slot && photo && photo.image.parent !== slot) slot.add(photo.image);
  }
}
