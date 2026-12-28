import type { GameAnalysis } from './types';

/**
 * Analysis cache: IndexedDB (`chess-coach` db, `analyses` store), keyed by
 * `${gameKey}@d${depth}`. Falls back to localStorage when IndexedDB is
 * unavailable. Reopening an analyzed game is instant; only new games run
 * the engine.
 */

const DB_NAME = 'chess-coach';
const STORE = 'analyses';
const LS_PREFIX = 'chess-coach-analysis:';

export const analysisKey = (gameKey: string, depth: number) => `${gameKey}@d${depth}`;

function openDb(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

let dbPromise: Promise<IDBDatabase | null> | null = null;
const db = () => (dbPromise ??= openDb());

export async function loadAnalysis(gameKey: string, depth: number): Promise<GameAnalysis | null> {
  const key = analysisKey(gameKey, depth);
  const database = await db();
  if (database) {
    const value = await new Promise<GameAnalysis | null>((resolve) => {
      try {
        const req = database.transaction(STORE, 'readonly').objectStore(STORE).get(key);
        req.onsuccess = () => resolve((req.result as GameAnalysis) ?? null);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
    if (value) return value;
  }
  try {
    const raw = localStorage.getItem(LS_PREFIX + key);
    return raw ? (JSON.parse(raw) as GameAnalysis) : null;
  } catch {
    return null;
  }
}

export async function saveAnalysis(analysis: GameAnalysis): Promise<void> {
  const key = analysisKey(analysis.gameKey, analysis.depth);
  const database = await db();
  if (database) {
    const ok = await new Promise<boolean>((resolve) => {
      try {
        const tx = database.transaction(STORE, 'readwrite');
        tx.objectStore(STORE).put(analysis, key);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
      } catch {
        resolve(false);
      }
    });
    if (ok) return;
  }
  try {
    localStorage.setItem(LS_PREFIX + key, JSON.stringify(analysis));
  } catch {
    // Storage full — analysis still works for this session from memory.
  }
}

export async function loadAllAnalyses(depth: number): Promise<GameAnalysis[]> {
  const suffix = `@d${depth}`;
  const out = new Map<string, GameAnalysis>();
  const database = await db();
  if (database) {
    await new Promise<void>((resolve) => {
      try {
        const req = database.transaction(STORE, 'readonly').objectStore(STORE).openCursor();
        req.onsuccess = () => {
          const cursor = req.result;
          if (!cursor) return resolve();
          if (String(cursor.key).endsWith(suffix)) {
            const value = cursor.value as GameAnalysis;
            out.set(value.gameKey, value);
          }
          cursor.continue();
        };
        req.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  }
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k?.startsWith(LS_PREFIX) && k.endsWith(suffix)) {
        const value = JSON.parse(localStorage.getItem(k)!) as GameAnalysis;
        if (!out.has(value.gameKey)) out.set(value.gameKey, value);
      }
    }
  } catch {
    // ignore
  }
  return [...out.values()];
}
