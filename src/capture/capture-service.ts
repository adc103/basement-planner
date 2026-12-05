import { formatLength } from '../core/units.js';
import { AssetManager, Group, Matrix4, Mesh, Vector3, type Object3D } from '@iwsdk/core';
import { unzip } from 'fflate';
import { analyzeMesh, cameraPositions, detectUp, wallFaces, pickCaptureFiles, rotatePositions, upRotation, type MeshAnalysis, type Up } from '../core/capture.js';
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

  /** Import an export ZIP (from the file picker, or a URL in tests). */
  async importZip(bytes: Uint8Array, fileName: string): Promise<void> {
    this.emit(`Reading ${fileName}...`);
    let entries: Record<string, Uint8Array>;
    try {
      entries = await new Promise((resolve, reject) => unzip(bytes, (err, out) => (err ? reject(err) : resolve(out))));
    } catch {
      return this.emit('That file is not a ZIP. Use the export ZIP from hyperscape-spz-tools.');
    }
    const files = pickCaptureFiles(entries);
    if ('error' in files) return this.emit(files.error);
    let scene: Object3D;
    let positions: Float32Array;
    try {
      ({ scene, positions } = await loadMesh(files.mesh));
    } catch {
      return this.emit('The room mesh in that ZIP could not be read.');
    }
    if (positions.length < 9 * 12) return this.emit('The room mesh in that ZIP is nearly empty.');
    // Meshes come Y-up or Z-up (Hyperscape's is Z-up): find out, then work Y-up.
    const up = detectUp(positions, cameraPositions(files.cameras));
    scene = upright(scene, up);
    const upright3 = rotatePositions(positions, upRotation(up));
    const analysis = analyzeMesh(upright3);
    const { wallSlice: _slice, ...summary } = analysis;
    const name = typeof files.info?.name === 'string' ? (files.info.name as string) : fileName.replace(/\.zip$/i, '');
    const meta: CaptureMeta = { name, importedAt: new Date().toISOString(), bytes: bytes.length, hasSplat: !!files.spz, analysis: summary, up, pose: null, fit: null };
    try {
      await saveCapture(meta, files.mesh, files.spz);
    } catch {
      return this.emit('Not enough storage on this device to keep the capture.');
    }
    this.current = { meta, scene, analysis, walls: wallFaces(upright3, analysis.floorY, analysis.ceilingY) };
    this.candidate = null;
    this.emit(describe(meta));
  }

  /** On start: bring back a capture imported earlier. */
  async restore(): Promise<void> {
    const meta = loadCaptureMeta();
    if (!meta) return;
    const mesh = await loadCaptureMesh();
    if (!mesh) return this.emit('The saved capture is missing; import it again.');
    try {
      const { scene, positions } = await loadMesh(mesh);
      const up = meta.up ?? { axis: 1, sign: 1 };
      const p = rotatePositions(positions, upRotation(up));
      const analysis = analyzeMesh(p);
      // A proposal saved by an older build as if it were the placement: it was never accepted.
      if (meta.pose && meta.confirmed === false) {
        meta.pose = null;
        meta.fit = null;
        saveCaptureMeta(meta);
      }
      this.current = { meta, scene: upright(scene, up), analysis, walls: wallFaces(p, analysis.floorY, analysis.ceilingY) };
      this.candidate = null;
      this.emit(describe(meta));
    } catch {
      this.emit('The saved capture could not be read; import it again.');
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
    this.current.meta = { ...this.current.meta, pose, fit: fit ?? this.current.meta.fit ?? null, confirmed: true };
    this.candidate = null;
    saveCaptureMeta(this.current.meta);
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

  async remove(): Promise<void> {
    await clearCapture();
    this.current = null;
    this.emit('Capture removed.');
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

/** Load the GLB through the SDK's asset loader and flatten it to world-space triangles. */
async function loadMesh(glb: Uint8Array): Promise<{ scene: Object3D; positions: Float32Array }> {
  const url = URL.createObjectURL(new Blob([glb as unknown as BlobPart], { type: 'model/gltf-binary' }));
  try {
    const key = `capture-mesh-${++loadCount}`;
    const gltf = await AssetManager.loadGLTF(url, key);
    const scene = gltf.scene;
    scene.updateMatrixWorld(true);
    // Count triangle corners first so the output is one allocation, even for big scans.
    const meshes: Mesh[] = [];
    let corners = 0;
    scene.traverse((o) => {
      if (!(o instanceof Mesh)) return;
      meshes.push(o);
      const g = o.geometry;
      corners += g.index ? g.index.count : g.getAttribute('position').count;
    });
    const out = new Float32Array(corners * 3);
    const v = new Vector3();
    let k = 0;
    for (const o of meshes) {
      const pos = o.geometry.getAttribute('position');
      const index = o.geometry.index;
      const count = index ? index.count : pos.count;
      for (let i = 0; i < count; i++) {
        v.fromBufferAttribute(pos, index ? index.getX(i) : i).applyMatrix4(o.matrixWorld);
        out[k++] = v.x;
        out[k++] = v.y;
        out[k++] = v.z;
      }
    }
    return { scene, positions: out };
  } finally {
    URL.revokeObjectURL(url);
  }
}
