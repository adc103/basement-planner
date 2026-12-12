import type { MeshAnalysis, Up } from '../core/capture.js';
import type { Pose2 } from '../core/scanFit.js';

/** What we remember about the imported capture (small; the files live in OPFS). */
export interface CaptureMeta {
  name: string;
  /** Committed OPFS generation. Older captures store files directly in capture/. */
  storageId?: string;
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
// A metadata pointer commits both files together. Serialize writers so cleanup
// from a save or a remove cannot delete another writer's generation.
let writes: Promise<unknown> = Promise.resolve();
function enqueue<T>(operation: () => Promise<T>): Promise<T> {
  const result = writes.then(async (): Promise<T> => {
    // Also serialize writes from multiple tabs where the browser supports Web Locks.
    const locks = globalThis.navigator?.locks;
    return locks ? await locks.request(META_KEY, operation) : operation();
  });
  writes = result.catch(() => undefined);
  return result;
}

export function saveCapture(meta: CaptureMeta, mesh: Uint8Array, spz: Uint8Array | null): Promise<CaptureMeta> {
  return enqueue(async () => {
    const previous = loadCaptureMeta();
    const base = await captureDir(true);
    const storageId = 'generation-' + crypto.randomUUID();
    const next = { ...meta, storageId };
    try {
      const dir = await base.getDirectoryHandle(storageId, { create: true });
      await write(dir, 'mesh.glb', mesh);
      if (spz) await write(dir, 'splat.spz', spz);
      localStorage.setItem(META_KEY, JSON.stringify(next));
    } catch (error) {
      await base.removeEntry(storageId, { recursive: true }).catch(() => undefined);
      throw error;
    }
    if (previous?.storageId) await base.removeEntry(previous.storageId, { recursive: true }).catch(() => undefined);
    else {
      await base.removeEntry('mesh.glb').catch(() => undefined);
      await base.removeEntry('splat.spz').catch(() => undefined);
    }
    return next;
  });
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
      (meta.storageId === undefined || (typeof meta.storageId === 'string' && /^generation-[0-9a-f-]{36}$/i.test(meta.storageId))) &&
      'pose' in meta &&
      !('confirmed' in meta);
    if (!current) return null;
    return meta as CaptureMeta;
  } catch {
    return null;
  }
}

export function saveCaptureMeta(meta: CaptureMeta): boolean {
  try {
    const saved = loadCaptureMeta();
    if (!saved || saved.storageId !== meta.storageId || saved.importedAt !== meta.importedAt) return false;
    localStorage.setItem(META_KEY, JSON.stringify(meta));
    return true;
  } catch {
    return false;
  }
}

async function loadFile(name: string, meta: CaptureMeta | null): Promise<Uint8Array | null> {
  if (!meta) return null;
  try {
    const base = await captureDir(false);
    const dir = meta.storageId ? await base.getDirectoryHandle(meta.storageId) : base;
    const file = await (await dir.getFileHandle(name)).getFile();
    return new Uint8Array(await file.arrayBuffer());
  } catch {
    return null;
  }
}

export function loadCaptureMesh(meta = loadCaptureMeta()): Promise<Uint8Array | null> {
  return loadFile('mesh.glb', meta);
}

export function loadCaptureSplat(meta = loadCaptureMeta()): Promise<Uint8Array | null> {
  return loadFile('splat.spz', meta?.hasSplat ? meta : null);
}

export function clearCapture(): Promise<void> {
  return enqueue(async () => {
    try { localStorage.removeItem(META_KEY); } catch { /* localStorage unavailable */ }
    try {
      const root = await navigator.storage.getDirectory();
      await root.removeEntry(DIR, { recursive: true });
    } catch {
      // OPFS can be unavailable in private browsing, or already empty.
    }
  });
}

async function captureDir(create: boolean): Promise<FileSystemDirectoryHandle> {
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle(DIR, { create });
}

async function write(dir: FileSystemDirectoryHandle, name: string, data: Uint8Array): Promise<void> {
  const handle = await dir.getFileHandle(name, { create: true });
  const w = await handle.createWritable();
  try {
    await w.write(data as unknown as BufferSource);
    await w.close();
  } catch (error) {
    await w.abort().catch(() => undefined);
    throw error;
  }
}
