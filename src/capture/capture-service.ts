import { photoJPEG } from './photo-jpeg.js';
import { formatLength } from '../core/units.js';
import { AssetManager, Group, Matrix4, Mesh, Vector3, type Object3D } from '@iwsdk/core';
import { unzip } from 'fflate';
import { cameraPositions, pickCaptureFiles, upRotation, type MeshAnalysis, type MeshPart, type Up } from '../core/capture.js';
import { measureMesh } from './measure-mesh.js';
import { debugLog } from '../app/debug-report.js';
import type { MeshResult } from './measure-mesh-messages.js';
import { clearCapture, loadCaptureMesh, loadCaptureMeta, saveCapture, saveCaptureMeta, type CaptureMeta } from './capture-store.js';
import type { Pose2 } from '../core/scanFit.js';

export interface LoadedCapture {
  meta: CaptureMeta;
  /** The room mesh as loaded, turned Y up. */
  scene: Object3D;
  analysis: MeshAnalysis;
  /** Wall faces only (Y up, capture meters): what is shown while lining it up. */
  walls: Float32Array;
}

type Listener = (c: LoadedCapture | null, status: string) => void;

/**
 * Owns the imported capture: import from a ZIP, restore on start, remove.
 * One capture at a time. Listeners hear about every change.
 */
class CaptureService {
  current: LoadedCapture | null = null;
  status = '';
  private listeners = new Set<Listener>();

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(status: string): void {
    this.status = status;
    for (const fn of this.listeners) fn(this.current, status);
  }

  /** Open an owned, uncropped camera stream. Abort closes every track, even if
   * permission resolves after the user has already cancelled. */
  async openPhotoPreview(signal:AbortSignal):Promise<HTMLVideoElement>{
    if(!navigator.mediaDevices?.getUserMedia)throw new Error('No browser camera is available.');
    signal.throwIfAborted();
    const stream=await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:'environment'},width:{ideal:1280},height:{ideal:960},aspectRatio:{ideal:4/3}}});
    const video=document.createElement('video');
    const stop=()=>{stream.getTracks().forEach(track=>track.stop());video.pause();video.srcObject=null;};
    try{
      signal.throwIfAborted();signal.addEventListener('abort',stop,{once:true});
      video.muted=true;video.playsInline=true;video.srcObject=stream;await video.play();signal.throwIfAborted();
      return video;
    }catch(error){signal.removeEventListener('abort',stop);stop();throw error;}
  }

  /** Capture the full video frame, including the same aspect ratio as the viewfinder. */
  async takePhoto(signal: AbortSignal, annotate: (ctx: CanvasRenderingContext2D) => void, preview?:HTMLVideoElement): Promise<Blob> {
    const owned=preview?undefined:new AbortController();
    const stop=()=>owned?.abort();
    signal.addEventListener('abort',stop,{once:true});
    try{
      signal.throwIfAborted();
      const video=preview??await this.openPhotoPreview(owned!.signal);
      signal.throwIfAborted();
      const canvas = document.createElement('canvas');
      canvas.width = Math.min(768, video.videoWidth);
      canvas.height = Math.round(canvas.width * video.videoHeight / video.videoWidth);
      const ctx = canvas.getContext('2d');
      if (!ctx || !canvas.width || !canvas.height) throw new Error('Camera frame unavailable.');
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      annotate(ctx);
      const jpeg = await photoJPEG(canvas,signal);
      signal.throwIfAborted();
      if (!jpeg) throw new Error('Camera frame unavailable.');
      return jpeg;
    } finally {
      signal.removeEventListener('abort',stop);owned?.abort();
    }
  }

  private captureRevision = 0;

  /** Import an export ZIP (from the file picker, or a URL in tests). */
  async importZip(bytes: Uint8Array, fileName: string): Promise<void> {
    const revision = ++this.captureRevision;
    this.emit(`Reading ${fileName}...`);
    let entries: Record<string, Uint8Array>;
    try {
      entries = await new Promise((resolve, reject) => unzip(bytes, (err, out) => (err ? reject(err) : resolve(out))));
    } catch {
      if (revision === this.captureRevision) this.emit('That file is not a ZIP. Use the export ZIP from hyperscape-spz-tools.');
      return;
    }
    if (revision !== this.captureRevision) return;
    const files = pickCaptureFiles(entries);
    if ('error' in files) return this.emit(files.error);
    let scene: Object3D;
    let measured: MeshResult;
    try {
      const loaded = await loadMesh(files.mesh);
      if (revision !== this.captureRevision) return;
      scene = loaded.scene;
      this.emit(`Measuring the room in ${fileName}...`);
      // Meshes come Y-up or Z-up (Hyperscape's is Z-up): found in the worker, then measured Y-up.
      measured = await measureMesh(loaded.parts, null, cameraPositions(files.cameras));
    } catch {
      if (revision === this.captureRevision) this.emit('The room mesh in that ZIP could not be read.');
      return;
    }
    if (revision !== this.captureRevision) return;
    if (measured.triangles < 12) return this.emit('The room mesh in that ZIP is nearly empty.');
    const { up, analysis, walls } = measured;
    scene = upright(scene, up);
    const { wallSlice: _slice, ...summary } = analysis;
    const name = typeof files.info?.name === 'string' ? (files.info.name as string) : fileName.replace(/\.zip$/i, '');
    let meta: CaptureMeta;
    try {
      if (revision !== this.captureRevision) return;
      meta = await saveCapture({ name, importedAt: new Date().toISOString(), bytes: bytes.length, hasSplat: !!files.spz, analysis: summary, up, pose: null, fit: null }, files.mesh, files.spz);
    } catch {
      if (revision === this.captureRevision) this.emit('Not enough storage on this device to keep the capture.');
      return;
    }
    if (revision !== this.captureRevision) return;
    this.current = { meta, scene, analysis, walls };
    this.candidate = null;
    this.emit(describe(meta));
  }

  /** On start: bring back a capture imported earlier. */
  async restore(): Promise<void> {
    const revision = this.captureRevision;
    const meta = loadCaptureMeta();
    if (!meta) return;
    const mesh = await loadCaptureMesh(meta);
    if (revision !== this.captureRevision) return;
    if (!mesh) return this.emit('The saved capture is missing; import it again.');
    try {
      const t0 = performance.now();
      const { scene, parts } = await loadMesh(mesh);
      const loaded = performance.now() - t0;
      const up = meta.up;
      // Measured in a worker: the room mesh is big, and the app keeps drawing meanwhile.
      const { analysis, walls, ms } = await measureMesh(parts, up, null);
      debugLog.live.captureRestore = `mesh loaded in ${Math.round(loaded)} ms, measured in ${Math.round(ms)} ms (worker, off the main thread), ${analysis.triangles.toLocaleString()} triangles`;
      console.info(`[capture] restore: ${debugLog.live.captureRestore}`);
      if (revision !== this.captureRevision) return;
      this.current = { meta, scene: upright(scene, up), analysis, walls };
      this.candidate = null;
      this.emit(describe(meta));
    } catch {
      if (revision === this.captureRevision) this.emit('The saved capture could not be read; import it again.');
    }
  }

  /**
   * A placement being considered (an automatic proposal, or where a new scan
   * first appears) and not accepted yet: shown while lining up, never used
   * for cut-outs or anything else, never saved. meta.pose is the accepted one.
   */
  candidate: { pose: Pose2; fit: { rms: number; matched: number } | null } | null = null;

  /** Accept a placement (yours by hand, a fine fit, or Use this fit): saved, restored next time, used everywhere. */
  setPose(pose: Pose2, fit: { rms: number; matched: number } | null = null): void {
    if (!this.current) return;
    const yaw = Math.atan2(Math.sin(pose.yaw), Math.cos(pose.yaw));
    pose = { ...pose, yaw };
    this.current.meta = { ...this.current.meta, pose, fit: fit ?? this.current.meta.fit ?? null };
    this.candidate = null;
    if (!saveCaptureMeta(this.current.meta)) this.emit('Capture placement could not be saved on this device.');
  }

  /** Show a placement to consider, leaving the accepted one as it is. */
  setCandidate(pose: Pose2, fit: { rms: number; matched: number } | null = null): void {
    if (!this.current) return;
    this.candidate = { pose: { ...pose, yaw: Math.atan2(Math.sin(pose.yaw), Math.cos(pose.yaw)) }, fit };
  }

  /** Use this fit: the candidate becomes the placement. */
  acceptCandidate(): boolean {
    const c = this.candidate;
    if (!c) return false;
    this.setPose(c.pose, c.fit);
    return true;
  }

  /** The placement to show while lining up: the candidate if there is one, else the accepted one. */
  shownPose(): Pose2 | null {
    return this.candidate?.pose ?? this.current?.meta.pose ?? null;
  }

  async remove(status = 'Capture removed.'): Promise<void> {
    const revision = ++this.captureRevision;
    this.current = null;
    this.candidate = null;
    await clearCapture();
    if (revision === this.captureRevision) this.emit(status);
  }
}

export const captureService = new CaptureService();

export function describe(meta: CaptureMeta): string {
  const a = meta.analysis;
  const sqft = Math.round(a.floorAreaM2 * 10.7639);
  const ceiling = a.ceilingY !== null ? `, ceiling ${formatLength((a.ceilingY - a.floorY) / 0.0254, 1)}` : '';
  return `Capture "${meta.name}": ${sqft.toLocaleString()} sq ft of floor scanned${ceiling}, ${a.triangles.toLocaleString()} triangles.`;
}

/** Wrap the loaded mesh so it shows the right way up (Y up). */
function upright(scene: Object3D, up: Up): Object3D {
  const m = upRotation(up);
  const g = new Group();
  g.name = 'CaptureMesh';
  g.quaternion.setFromRotationMatrix(new Matrix4().set(m[0], m[1], m[2], 0, m[3], m[4], m[5], 0, m[6], m[7], m[8], 0, 0, 0, 0, 1));
  g.add(scene);
  return g;
}

let loadCount = 0;

/**
 * Load the GLB through the SDK's asset loader. Its meshes' vertex data is
 * copied out for measuring in a worker (see measureMesh); the copies are
 * plain memory copies, the per-triangle work happens there.
 */
async function loadMesh(glb: Uint8Array): Promise<{ scene: Object3D; parts: MeshPart[] }> {
  const url = URL.createObjectURL(new Blob([glb as unknown as BlobPart], { type: 'model/gltf-binary' }));
  try {
    const key = `capture-mesh-${++loadCount}`;
    const gltf = await AssetManager.loadGLTF(url, key);
    const scene = gltf.scene;
    scene.updateMatrixWorld(true);
    const parts: MeshPart[] = [];
    const v = new Vector3();
    scene.traverse((o) => {
      if (!(o instanceof Mesh)) return;
      const pos = o.geometry.getAttribute('position');
      const index = o.geometry.index;
      const matrix = o.matrixWorld.toArray();
      if (pos.array instanceof Float32Array && !('isInterleavedBufferAttribute' in pos) && pos.itemSize === 3 && !pos.normalized) {
        // Plain positions: copied as they are.
        const idx = index ? (index.array instanceof Uint16Array ? index.array.slice() : Uint32Array.from(index.array)) : null;
        parts.push({ positions: pos.array.slice(0, pos.count * 3), index: idx, matrix });
      } else {
        // Packed or quantized positions: read through three.js (rare for Hyperscape's mesh).
        const out = new Float32Array(pos.count * 3);
        for (let i = 0; i < pos.count; i++) {
          v.fromBufferAttribute(pos, i);
          out[i * 3] = v.x;
          out[i * 3 + 1] = v.y;
          out[i * 3 + 2] = v.z;
        }
        parts.push({ positions: out, index: index ? Uint32Array.from(index.array) : null, matrix });
      }
    });
    return { scene, parts };
  } finally {
    URL.revokeObjectURL(url);
  }
}
