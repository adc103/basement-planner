import type { MeshAnalysis, Up } from '../core/capture.js';
import type { Pose2 } from '../core/scanFit.js';

/** What we remember about the imported capture (small; the files live in OPFS). */
export interface CaptureMeta {
  name: string;
  importedAt: string;
  bytes: number;
  hasSplat: boolean;
  analysis: Omit<MeshAnalysis, 'wallSlice'>;
  /** Which way is up in the mesh as stored (found at import). */
  up: Up;
  /** Where the capture sits in the plan (capture x/z to plan meters); null until placed. */
  pose: Pose2 | null;
  /** How well the last Fit matched, for the panel: rms meters and share matched. */
  fit: { rms: number; matched: number } | null;
}

const META_KEY = 'bp:capture:v1';
const DIR = 'capture';

/**
 * The imported capture's files live in the browser's private file storage
 * (OPFS), which holds tens of MB fine and survives reloads; a small summary
 * sits in localStorage so the app knows what it has without reading them.
 */
export async function saveCapture(meta: CaptureMeta, mesh: Uint8Array, spz: Uint8Array | null): Promise<void> {
  const dir = await captureDir(true);
  await write(dir, 'mesh.glb', mesh);
  if (spz) await write(dir, 'splat.spz', spz);
  else await dir.removeEntry('splat.spz').catch(() => undefined);
  localStorage.setItem(META_KEY, JSON.stringify(meta));
}

/** The saved capture's summary, or null. One saved by an older version of the app is forgotten (import it again). */
export function loadCaptureMeta(): CaptureMeta | null {
  try {
    const raw = localStorage.getItem(META_KEY);
    const meta = raw ? (JSON.parse(raw) as Partial<CaptureMeta>) : null;
    if (!meta) return null;
    const current =
      typeof meta.name === 'string' &&
      typeof meta.importedAt === 'string' &&
      typeof meta.hasSplat === 'boolean' &&
      !!meta.analysis &&
      !!meta.up &&
      (meta.up.axis === 0 || meta.up.axis === 1 || meta.up.axis === 2) &&
      (meta.up.sign === 1 || meta.up.sign === -1) &&
      'pose' in meta &&
      !('confirmed' in meta);
    if (!current) {
      void clearCapture();
      return null;
    }
    return meta as CaptureMeta;
  } catch {
    return null;
  }
}

export function saveCaptureMeta(meta: CaptureMeta): void {
  localStorage.setItem(META_KEY, JSON.stringify(meta));
}

export async function loadCaptureMesh(): Promise<Uint8Array | null> {
  try {
    const dir = await captureDir(false);
    const file = await (await dir.getFileHandle('mesh.glb')).getFile();
    return new Uint8Array(await file.arrayBuffer());
  } catch {
    return null;
  }
}

export async function loadCaptureSplat(): Promise<Uint8Array | null> {
  try {
    const dir = await captureDir(false);
    const file = await (await dir.getFileHandle('splat.spz')).getFile();
    return new Uint8Array(await file.arrayBuffer());
  } catch {
    return null;
  }
}

export async function clearCapture(): Promise<void> {
  localStorage.removeItem(META_KEY);
  const root = await navigator.storage.getDirectory();
  await root.removeEntry(DIR, { recursive: true }).catch(() => undefined);
}

async function captureDir(create: boolean): Promise<FileSystemDirectoryHandle> {
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle(DIR, { create });
}

async function write(dir: FileSystemDirectoryHandle, name: string, data: Uint8Array): Promise<void> {
  const handle = await dir.getFileHandle(name, { create: true });
  const w = await handle.createWritable();
  await w.write(data as unknown as BufferSource);
  await w.close();
}
