import type { UIKit, UIKitMLAsset } from '@iwsdk/core';
import { attachmentKind, MAX_FILES, readAttachment, type AIFileAttachment } from '../ai/attachments.js';
import { workspacePreferences } from '../app/workspace-preferences.js';
import {
  compressAttachmentImage,
  disposeWorkspacePhoto,
  makeWorkspacePhoto,
  MAX_PHOTOS,
  paintWorkspacePhotos,
  type WorkspacePhoto,
} from './workspace-photos.js';

/** What one request takes with it: its photos and files. */
export type AttachmentSet = { photos: WorkspacePhoto[]; files: AIFileAttachment[] };

/**
 * Photos and files attached to the next Ask AI request: the camera adds
 * photos, Attach adds images and text or PDF files. A request takes them
 * (take), and they come back if it fails (restore) or go when it succeeds
 * (disposeTaken).
 */
export class WorkspaceAttachments {
  readonly photos: WorkspacePhoto[] = [];
  readonly files: AIFileAttachment[] = [];
  private request?: AbortController;
  private taken: AttachmentSet | null = null;

  /** Files are still being read. */
  get loading(): boolean {
    return !!this.request;
  }
  get full(): boolean {
    return this.files.length >= MAX_FILES && this.photos.length >= MAX_PHOTOS;
  }

  /**
   * Read picked files: images become photos, text and PDF files are kept as
   * files, within their limits. Returns what to tell the person, or '' when
   * it was cancelled.
   */
  async attach(selected: readonly File[], repaint: () => void): Promise<string> {
    const request = (this.request = new AbortController());
    repaint();
    let rejected = 0;
    try {
      for (const file of selected) {
        request.signal.throwIfAborted();
        try {
          const kind = attachmentKind(file);
          if (kind === 'image' && this.photos.length < MAX_PHOTOS) {
            const jpeg = await compressAttachmentImage(file, request.signal);
            const photo = await makeWorkspacePhoto(jpeg, undefined, request.signal);
            if (request.signal.aborted) {
              disposeWorkspacePhoto(photo);
              break;
            }
            this.photos.push(photo);
          } else if ((kind === 'text' || kind === 'pdf') && this.files.length < MAX_FILES) {
            const attachment = await readAttachment(file);
            request.signal.throwIfAborted();
            this.files.push(attachment);
          } else rejected++;
        } catch {
          if (request.signal.aborted) break;
          rejected++;
        }
      }
      if (request.signal.aborted) return '';
      return rejected ? 'Some attachments were unsupported, too large, or exceeded the limit.' : 'Attachments ready.';
    } catch {
      return '';
    } finally {
      if (this.request === request) {
        this.request = undefined;
        repaint();
      }
    }
  }

  /** Remove one file by its slot (its remove button). */
  removeFile(index: number): void {
    this.files.splice(index, 1);
  }

  /** Hand everything to a request; they are restored if it fails. */
  take(): AttachmentSet {
    const set = { photos: this.photos.splice(0), files: this.files.splice(0) };
    for (const photo of set.photos) photo.image.removeFromParent();
    this.taken = set;
    return set;
  }

  /** The request failed: what it took comes back. */
  restore(): void {
    const set = this.taken;
    this.taken = null;
    if (!set) return;
    this.photos.push(...set.photos);
    this.files.push(...set.files);
  }

  /** The request succeeded: what it took is no longer needed. */
  disposeTaken(): void {
    const set = this.taken;
    this.taken = null;
    if (set) for (const photo of set.photos) disposeWorkspacePhoto(photo);
  }

  /** Drop everything, including what a request took and any reading in progress. */
  clear(): void {
    this.disposeTaken();
    this.request?.abort();
    this.request = undefined;
    this.files.length = 0;
    for (const photo of this.photos) disposeWorkspacePhoto(photo);
    this.photos.length = 0;
  }

  /** Show the photo thumbnails and file chips in the panel. */
  paint(doc: UIKitMLAsset | undefined, busy: boolean): void {
    paintWorkspacePhotos(doc, this.photos, busy, this.files.length > 0, workspacePreferences().camera);
    doc?.getElementById('ai-attach')?.setProperties({ disabled: busy || this.full });
    for (let i = 0; i < MAX_FILES; i++) {
      const f = this.files[i];
      doc?.getElementById('ai-file-slot-' + i)?.setProperties({ display: f ? 'flex' : 'none' });
      doc?.getElementById('ai-file-remove-' + i)?.setProperties({ disabled: busy });
      doc?.getElementById<UIKit.Text>('ai-file-label-' + i)?.setProperties({
        text: f
          ? f.name.slice(0, 32) +
            ' · ' +
            Math.ceil(f.size / 1024) +
            ' KB' +
            (f.kind === 'text' && f.truncated ? ' (trimmed)' : '')
          : '',
      });
    }
  }
}
