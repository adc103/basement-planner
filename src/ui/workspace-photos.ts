import { CanvasTexture, SRGBColorSpace, UIKit, type UIKitMLAsset } from '@iwsdk/core';
import type { AIPhotoContext } from '../core/aiContext.js';

export const MAX_PHOTOS = 4;
export type WorkspacePhoto = {
  blob: Blob;
  guide?: Blob;
  frame?: import('../core/photo-measure.js').Frame;
  context: AIPhotoContext | undefined;
  texture: CanvasTexture;
  image: UIKit.Image<any>;
};

/** A small owned texture, independent of the full-size JPEG sent to the provider. */
export async function makeWorkspacePhoto(
  blob: Blob,
  context: AIPhotoContext | undefined,
  signal: AbortSignal,
  frame?: HTMLCanvasElement,
): Promise<WorkspacePhoto> {
  const url = frame ? undefined : URL.createObjectURL(blob);
  let texture: CanvasTexture | undefined;
  try {
    let source:HTMLCanvasElement|HTMLImageElement;
    if(frame)source=frame;
    else{
      const img=document.createElement('img');
      img.src=url!;
      await img.decode();
      source=img;
    }
    signal.throwIfAborted();
    const canvas = document.createElement('canvas');
    canvas.width = 168;
    canvas.height = 104;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Photo preview unavailable.');
    // Keep the actual photo boundaries visible, including portrait shots.
    ctx.fillStyle = '#101a1c';
    ctx.fillRect(0,0,canvas.width,canvas.height);
    const scale = Math.min(canvas.width / source.width, canvas.height / source.height);
    const w = source.width * scale,
      h = source.height * scale;
    ctx.drawImage(source, (canvas.width - w) / 2, (canvas.height - h) / 2, w, h);
    texture = new CanvasTexture(canvas);
    texture.colorSpace = SRGBColorSpace;
    const image = new UIKit.Image({
      src: texture,
      width: 84,
      height: 52,
      borderRadius: 6,
      flexShrink: 0,
      pointerEvents: 'none',
    });
    image.name = 'AI photo thumbnail';
    return { blob, context, texture, image };
  } catch (error) {
    texture?.dispose();
    throw error;
  } finally {
    if(url)URL.revokeObjectURL(url);
  }
}

export function disposeWorkspacePhoto(photo: WorkspacePhoto): void {
  photo.frame=undefined;
  photo.guide=undefined;
  photo.image.removeFromParent();
  photo.image.dispose();
  photo.texture.dispose();
}

export function paintWorkspacePhotos(
  doc: UIKitMLAsset | undefined,
  photos: readonly WorkspacePhoto[],
  busy: boolean,
  filesPresent = false,
  cameraEnabled = true,
): void {
  if (!doc) return;
  doc.getElementById('ai-photos')?.setProperties({ display: photos.length || filesPresent ? 'flex' : 'none' });
  const cameraDisabled = !cameraEnabled || busy || photos.length >= MAX_PHOTOS;
  doc
    .getElementById('ai-photo-add')
    ?.setProperties({
      display: photos.length && photos.length < MAX_PHOTOS ? 'flex' : 'none',
      disabled: cameraDisabled,
    });
  doc.getElementById('ai-look')?.setProperties({ disabled: cameraDisabled });
  doc
    .getElementById<UIKit.Text>('ai-look-label')
    ?.setProperties({ text: photos.length ? `Camera (${photos.length}/4)` : 'Camera' });
  for (let i = 0; i < MAX_PHOTOS; i++) {
    const photo = photos[i];
    doc.getElementById('ai-photo-slot-' + i)?.setProperties({ display: photo ? 'flex' : 'none' });
    doc.getElementById('ai-photo-remove-' + i)?.setProperties({ disabled: busy });
    const slot = doc.getElementById<UIKit.Container>('ai-photo-thumb-' + i);
    if (slot && photo && photo.image.parent !== slot) slot.add(photo.image);
  }
}

/** Compress user-selected images to bounded JPEGs before thumbnail creation. */
export async function compressAttachmentImage(file: File, signal: AbortSignal): Promise<Blob> {
  if (file.size > 20 * 1024 * 1024) throw new Error('Images must be 20 MB or smaller.');
  const url = URL.createObjectURL(file);
  try {
    const image = document.createElement('img');
    image.src = url;
    await image.decode();
    signal.throwIfAborted();
    const canvas = document.createElement('canvas'),
      scale = Math.min(1, 1280 / Math.max(image.naturalWidth, image.naturalHeight));
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Image processing unavailable.');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(
        (value) => (value ? resolve(value) : reject(new Error('Image compression failed.'))),
        'image/jpeg',
        0.84,
      ),
    );
    signal.throwIfAborted();
    return blob;
  } finally {
    URL.revokeObjectURL(url);
  }
}
