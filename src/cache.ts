import type { SourceData } from './types';

// v3: games gained clock fields (clocks/baseSeconds) for coach explanations;
// old cache is discarded so clock-pressure tags use real data.
const KEY = 'chess-coach-cache-v3';

export interface CacheShape {
  chesscomUsername: string;
  lichessUsername: string;
  savedAt: string;
  chesscom: SourceData | null;
  lichess: SourceData | null;
}

export function loadCache(): CacheShape | null {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as CacheShape) : null;
  } catch {
    return null;
  }
}

export function saveCache(cache: CacheShape): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(cache));
  } catch {
    // Storage full/unavailable — caching is best-effort.
  }
}
