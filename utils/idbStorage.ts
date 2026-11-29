import { PointPhotoRecord } from '../types';

const DB_NAME = 'gps_plus_db';
const DB_VERSION = 1;
const KV_STORE = 'kv_store';
const PHOTO_STORE = 'photos';
const MIGRATION_FLAG_KEY = '__idb_migrated_v1__';

export const POINT_PHOTO_UPDATED_EVENT = 'point-photo-updated';

let dbPromise: Promise<IDBDatabase> | null = null;
let idbBlocked = false;

const isIndexedDBSupported = (): boolean => {
  try {
    return typeof window !== 'undefined' && 'indexedDB' in window && window.indexedDB !== null;
  } catch {
    return false;
  }
};

export const openDatabase = (): Promise<IDBDatabase> => {
  if (idbBlocked || !isIndexedDBSupported()) {
    return Promise.reject(new Error('IndexedDB is unavailable in this environment.'));
  }

  if (dbPromise) return dbPromise;

  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    try {
      const request = window.indexedDB.open(DB_NAME, DB_VERSION);

      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(KV_STORE)) {
          db.createObjectStore(KV_STORE, { keyPath: 'key' });
        }
        if (!db.objectStoreNames.contains(PHOTO_STORE)) {
          db.createObjectStore(PHOTO_STORE, { keyPath: 'pointId' });
        }
      };

      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => {
          db.close();
          dbPromise = null;
        };
        resolve(db);
      };

      request.onerror = () => {
        dbPromise = null;
        reject(request.error || new Error('Failed to open IndexedDB.'));
      };

      request.onblocked = () => {
        console.warn('[IDB] Database upgrade blocked by another open tab.');
      };
    } catch (err) {
      idbBlocked = true;
      dbPromise = null;
      reject(err);
    }
  });

  return dbPromise;
};

export const idbGetAllKV = async (): Promise<Map<string, string>> => {
  const map = new Map<string, string>();
  const db = await openDatabase();
  return new Promise<Map<string, string>>((resolve, reject) => {
    const tx = db.transaction(KV_STORE, 'readonly');
    const store = tx.objectStore(KV_STORE);
    const req = store.getAll();

    req.onsuccess = () => {
      const rows = (req.result || []) as Array<{ key: string; value: string }>;
      for (const row of rows) {
        if (row && typeof row.key === 'string') {
          map.set(row.key, String(row.value));
        }
      }
      resolve(map);
    };
    req.onerror = () => reject(req.error);
  });
};

export const idbPutKV = async (key: string, value: string): Promise<void> => {
  try {
    const db = await openDatabase();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(KV_STORE, 'readwrite');
      const store = tx.objectStore(KV_STORE);
      store.put({ key, value: String(value) });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('Transaction aborted'));
    });
  } catch (err) {
    console.warn(`[IDB] Failed to persist key "${key}":`, err);
  }
};

export const idbPutBatchKV = async (entries: Array<[string, string]>): Promise<void> => {
  if (entries.length === 0) return;
  try {
    const db = await openDatabase();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(KV_STORE, 'readwrite');
      const store = tx.objectStore(KV_STORE);
      for (const [key, value] of entries) {
        store.put({ key, value: String(value) });
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('Transaction aborted'));
    });
  } catch (err) {
    console.warn('[IDB] Failed to persist batch KV:', err);
  }
};

export const idbDeleteKV = async (key: string): Promise<void> => {
  try {
    const db = await openDatabase();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(KV_STORE, 'readwrite');
      const store = tx.objectStore(KV_STORE);
      store.delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('Transaction aborted'));
    });
  } catch (err) {
    console.warn(`[IDB] Failed to delete key "${key}":`, err);
  }
};

export const idbClearKV = async (): Promise<void> => {
  try {
    const db = await openDatabase();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(KV_STORE, 'readwrite');
      const store = tx.objectStore(KV_STORE);
      store.clear();
      store.put({ key: MIGRATION_FLAG_KEY, value: 'true' });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('Transaction aborted'));
    });
  } catch (err) {
    console.warn('[IDB] Failed to clear KV store:', err);
  }
};

export const readLegacyLocalStorageEntries = (): Array<[string, string]> => {
  const entries: Array<[string, string]> = [];
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      for (let i = 0; i < window.localStorage.length; i++) {
        const key = window.localStorage.key(i);
        if (!key || key === '__probe_storage__' || key === '__storage_probe__') continue;
        const val = window.localStorage.getItem(key);
        if (val !== null) {
          entries.push([key, val]);
        }
      }
    }
  } catch (err) {
    console.warn('[IDB] Could not inspect localStorage for migration:', err);
  }
  return entries;
};

export const initAndMigrateKVStore = async (): Promise<Map<string, string>> => {
  const kvMap = await idbGetAllKV();
  const isMigrated = kvMap.get(MIGRATION_FLAG_KEY) === 'true';

  if (!isMigrated) {
    const legacyEntries = readLegacyLocalStorageEntries();
    const toWrite: Array<[string, string]> = [];

    for (const [k, v] of legacyEntries) {
      if (!kvMap.has(k)) {
        kvMap.set(k, v);
        toWrite.push([k, v]);
      }
    }

    kvMap.set(MIGRATION_FLAG_KEY, 'true');
    toWrite.push([MIGRATION_FLAG_KEY, 'true']);

    await idbPutBatchKV(toWrite);
  }

  return kvMap;
};

const emitPhotoUpdated = (pointIds: string[]) => {
  if (typeof window === 'undefined') return;
  try {
    window.dispatchEvent(new CustomEvent(POINT_PHOTO_UPDATED_EVENT, { detail: { pointIds } }));
  } catch {
    // Ignore CustomEvent failure in restricted environments
  }
};

export const savePointPhoto = async (record: PointPhotoRecord): Promise<void> => {
  const db = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(PHOTO_STORE, 'readwrite');
    const store = tx.objectStore(PHOTO_STORE);
    store.put(record);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('Fotoğraf kaydedilemedi.'));
    tx.onabort = () => reject(tx.error || new Error('Fotoğraf kaydı iptal edildi.'));
  });
  emitPhotoUpdated([record.pointId]);
};

export const getPointPhoto = async (pointId: string): Promise<PointPhotoRecord | null> => {
  if (!pointId) return null;
  try {
    const db = await openDatabase();
    return await new Promise<PointPhotoRecord | null>((resolve, reject) => {
      const tx = db.transaction(PHOTO_STORE, 'readonly');
      const store = tx.objectStore(PHOTO_STORE);
      const req = store.get(pointId);
      req.onsuccess = () => resolve((req.result as PointPhotoRecord) || null);
      req.onerror = () => reject(req.error);
    });
  } catch (err) {
    console.warn(`[IDB] Failed to read photo for point "${pointId}":`, err);
    return null;
  }
};

export const getPointPhotosByIds = async (pointIds: string[]): Promise<Map<string, PointPhotoRecord>> => {
  const result = new Map<string, PointPhotoRecord>();
  if (pointIds.length === 0) return result;
  try {
    const db = await openDatabase();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(PHOTO_STORE, 'readonly');
      const store = tx.objectStore(PHOTO_STORE);
      for (const id of pointIds) {
        const req = store.get(id);
        req.onsuccess = () => {
          if (req.result) {
            result.set(id, req.result as PointPhotoRecord);
          }
        };
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch (err) {
    console.warn('[IDB] Failed to batch read photos:', err);
  }
  return result;
};

export const getAllPhotoPointIds = async (): Promise<Set<string>> => {
  const ids = new Set<string>();
  try {
    const db = await openDatabase();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(PHOTO_STORE, 'readonly');
      const store = tx.objectStore(PHOTO_STORE);
      const req = store.getAllKeys();
      req.onsuccess = () => {
        const keys = req.result || [];
        for (const k of keys) {
          if (typeof k === 'string') ids.add(k);
        }
        resolve();
      };
      req.onerror = () => reject(req.error);
    });
  } catch (err) {
    console.warn('[IDB] Failed to read photo keys:', err);
  }
  return ids;
};

export const deletePointPhoto = async (pointId: string): Promise<void> => {
  if (!pointId) return;
  try {
    const db = await openDatabase();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(PHOTO_STORE, 'readwrite');
      const store = tx.objectStore(PHOTO_STORE);
      store.delete(pointId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('Transaction aborted'));
    });
    emitPhotoUpdated([pointId]);
  } catch (err) {
    console.warn(`[IDB] Failed to delete photo for point "${pointId}":`, err);
  }
};

export const deletePointPhotos = async (pointIds: string[]): Promise<void> => {
  if (pointIds.length === 0) return;
  try {
    const db = await openDatabase();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(PHOTO_STORE, 'readwrite');
      const store = tx.objectStore(PHOTO_STORE);
      for (const id of pointIds) {
        store.delete(id);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('Transaction aborted'));
    });
    emitPhotoUpdated(pointIds);
  } catch (err) {
    console.warn('[IDB] Failed to delete multiple point photos:', err);
  }
};
