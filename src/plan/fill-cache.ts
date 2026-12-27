/**
 * Keeps the images an image model returned for hidden areas, so comparing
 * layouts, undo or a new session does not pay for the same fill again.
 * Best effort: any storage failure means asking the model again.
 */
const DB = 'bp-hidden-fills';
const STORE = 'fills';
const MAX_ENTRIES = 24;
interface Entry { key: string; image: Blob; at: number }

let opened: Promise<IDBDatabase | null> | null = null;
function db(): Promise<IDBDatabase | null> {
  opened ??= new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'key' });
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return opened;
}

export async function readFill(key: string): Promise<Blob | null> {
  const d = await db();
  if (!d) return null;
  return new Promise((resolve) => {
    try {
      const req = d.transaction(STORE, 'readonly').objectStore(STORE).get(key);
      req.onsuccess = () => resolve((req.result as Entry | undefined)?.image ?? null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

/** Saves a fill, dropping the oldest beyond MAX_ENTRIES. */
export async function writeFill(key: string, image: Blob): Promise<void> {
  const d = await db();
  if (!d) return;
  try {
    const store = d.transaction(STORE, 'readwrite').objectStore(STORE);
    store.put({ key, image, at: Date.now() } satisfies Entry);
    // Keys and dates only: reading every image back would be wasteful.
    const seen: { key: IDBValidKey; at: number }[] = [];
    store.openCursor().onsuccess = (event) => {
      const cursor = (event.target as IDBRequest<IDBCursorWithValue | null>).result;
      if (cursor) {
        seen.push({ key: cursor.key, at: (cursor.value as Entry).at });
        cursor.continue();
      } else for (const old of seen.sort((a, b) => b.at - a.at).slice(MAX_ENTRIES)) store.delete(old.key);
    };
  } catch {
    // Storage full or blocked: ask again next time.
  }
}
