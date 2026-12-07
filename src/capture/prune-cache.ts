/**
 * Remembers which splats each cut-out set keeps after pruning (cutPrune), so
 * pruning (seconds on a Quest) runs once per capture, placement, cuts and side
 * rather than on every entry. Stores one bit per splat of the built set in
 * IndexedDB, keyed by a hash of everything the set and its pruning depend on.
 * Best effort: any storage failure means pruning again.
 */

import type { VisRegion, VisWindow } from '../core/splatVisibility.js';

const DB = 'bp-prune-cache';
const STORE = 'masks';
/** Bump when pruning changes what it keeps, so old masks are not reused. */
const PRUNE_VERSION = 2;
/** Masks kept; the oldest go first. */
const MAX_ENTRIES = 24;

interface Entry {
  key: string;
  n: number;
  keep: Uint8Array;
  at: number;
}

let opened: Promise<IDBDatabase | null> | null = null;
function db(): Promise<IDBDatabase | null> {
  opened ??= new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'key' });
      req.onsuccess = () => {
        // Let the cache be deleted (clearPruneCache, from another thread): close, and reopen next time.
        req.result.onversionchange = () => {
          req.result.close();
          opened = null;
        };
        resolve(req.result);
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return opened;
}

/** The cache key: capture, pruning version, and the set's inputs rounded to a millimetre. */
export function pruneKey(capture: string, toPlan: ArrayLike<number>, windows: VisWindow[], region: VisRegion): string {
  const round = (v: unknown): unknown =>
    typeof v === 'number' ? Math.round(v * 1000) / 1000 : Array.isArray(v) ? v.map(round) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, round(x)])) : v;
  const text = JSON.stringify([capture, PRUNE_VERSION, Array.from(toPlan, (x) => Math.round(x * 1e4) / 1e4), round(windows), round(region)]);
  // Two FNV-1a hashes with different seeds: 64 bits.
  let a = 0x811c9dc5, b = 0x01000193 ^ text.length;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193);
    b = Math.imul(b ^ c, 0x5bd1e995);
  }
  return (a >>> 0).toString(16).padStart(8, '0') + (b >>> 0).toString(16).padStart(8, '0');
}

/** The saved keep-mask for a set of n splats, or null. */
export async function readPruneMask(key: string, n: number): Promise<Uint8Array | null> {
  const d = await db();
  if (!d) return null;
  return new Promise((resolve) => {
    try {
      const req = d.transaction(STORE, 'readonly').objectStore(STORE).get(key);
      req.onsuccess = () => {
        const e = req.result as Entry | undefined;
        resolve(e && e.n === n && e.keep.length === Math.ceil(n / 8) ? e.keep : null);
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

/** Saves a set's keep-mask, dropping the oldest beyond MAX_ENTRIES. */
export async function writePruneMask(key: string, n: number, keep: Uint8Array): Promise<void> {
  const d = await db();
  if (!d) return;
  try {
    const store = d.transaction(STORE, 'readwrite').objectStore(STORE);
    store.put({ key, n, keep, at: Date.now() } satisfies Entry);
    const all = store.getAll();
    all.onsuccess = () => {
      const entries = (all.result as Entry[]).sort((x, y) => y.at - x.at);
      for (const e of entries.slice(MAX_ENTRIES)) store.delete(e.key);
    };
  } catch {
    // Storage full or blocked: prune again next time.
  }
}

/** Forget every saved pruning (test hook: cold-cache runs). */
export function clearPruneCache(): Promise<void> {
  return new Promise((resolve) => {
    try {
      const req = indexedDB.deleteDatabase(DB);
      req.onsuccess = req.onerror = req.onblocked = () => resolve();
    } catch {
      resolve();
    }
  });
}
