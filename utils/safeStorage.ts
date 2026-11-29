import {
  initAndMigrateKVStore,
  idbPutKV,
  idbDeleteKV,
  idbClearKV,
  readLegacyLocalStorageEntries,
} from './idbStorage';

// Unified resilient storage backed by IndexedDB (kv_store) with automatic one-time localStorage migration
// and synchronous in-memory cache for instant React initialization.

const INTERNAL_MIGRATION_KEY = '__idb_migrated_v1__';
const cache = new Map<string, string>();
let idbReady = false;
let hydrationPromise: Promise<void> | null = null;

export const isStorageAvailable = (): boolean => {
  return idbReady || cache.size > 0 || (typeof window !== 'undefined' && 'localStorage' in window);
};

export const hydrateSafeStorage = async (): Promise<void> => {
  if (hydrationPromise) return hydrationPromise;

  hydrationPromise = (async () => {
    try {
      const timeoutPromise = new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('IndexedDB hydration timeout')), 2500)
      );
      const idbMap = await Promise.race([initAndMigrateKVStore(), timeoutPromise]);
      for (const [k, v] of idbMap.entries()) {
        if (k !== INTERNAL_MIGRATION_KEY) {
          cache.set(k, v);
        }
      }
      idbReady = true;
    } catch (err) {
      console.warn('[safeStorage] IndexedDB unavailable, falling back to localStorage/memory:', err);
      idbReady = false;
      const legacy = readLegacyLocalStorageEntries();
      for (const [k, v] of legacy) {
        if (!cache.has(k)) {
          cache.set(k, v);
        }
      }
    }
  })();

  return hydrationPromise;
};

export const safeStorage = {
  getItem(key: string): string | null {
    if (cache.has(key)) {
      return cache.get(key) ?? null;
    }
    if (!idbReady) {
      try {
        if (typeof window !== 'undefined' && 'localStorage' in window) {
          const val = window.localStorage.getItem(key);
          if (val !== null) {
            cache.set(key, val);
            return val;
          }
        }
      } catch {
        // Ignore restricted localStorage
      }
    }
    return null;
  },

  setItem(key: string, value: string): void {
    const strVal = String(value);
    cache.set(key, strVal);
    if (idbReady) {
      void idbPutKV(key, strVal);
      return;
    }
    try {
      if (typeof window !== 'undefined' && 'localStorage' in window) {
        window.localStorage.setItem(key, strVal);
      }
    } catch (e) {
      console.warn(`[safeStorage] Fallback localStorage write failed for "${key}":`, e);
    }
  },

  removeItem(key: string): void {
    cache.delete(key);
    if (idbReady) {
      void idbDeleteKV(key);
      return;
    }
    try {
      if (typeof window !== 'undefined' && 'localStorage' in window) {
        window.localStorage.removeItem(key);
      }
    } catch (e) {
      console.warn(`[safeStorage] Fallback localStorage remove failed for "${key}":`, e);
    }
  },

  clear(): void {
    cache.clear();
    if (idbReady) {
      void idbClearKV();
      return;
    }
    try {
      if (typeof window !== 'undefined' && 'localStorage' in window) {
        window.localStorage.clear();
      }
    } catch (e) {
      console.warn('[safeStorage] Fallback localStorage clear failed:', e);
    }
  },

  getAllKeys(): string[] {
    const keys = new Set<string>(cache.keys());
    if (!idbReady) {
      try {
        if (typeof window !== 'undefined' && 'localStorage' in window) {
          for (let i = 0; i < window.localStorage.length; i++) {
            const k = window.localStorage.key(i);
            if (k && k !== INTERNAL_MIGRATION_KEY) keys.add(k);
          }
        }
      } catch {
        // Ignore
      }
    }
    keys.delete(INTERNAL_MIGRATION_KEY);
    return Array.from(keys);
  },
};

export default safeStorage;
