import { Chess } from 'chess.js';
import type { Game } from '../types';
import type { ParsedGame } from '../viewer';
import { buildAnalysis } from './analysis';
import { evaluateFen, stopSearch } from './stockfish';
import { loadAllAnalyses, loadAnalysis, saveAnalysis } from './store';
import { ANALYSIS_DEPTH, type GameAnalysis, type PositionEval } from './types';

/**
 * Analysis service: in-memory cache + running jobs with progress/cancel,
 * backed by the IndexedDB store. The viewer and the weakness panel both
 * subscribe here, so a background re-render never loses a running analysis.
 */

export interface JobState {
  done: number;
  total: number;
  error: string | null;
}

const memory = new Map<string, GameAnalysis>();
const jobs = new Map<string, JobState & { cancelled: boolean }>();
const listeners = new Set<() => void>();

export function onAnalysisChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
function emit(): void {
  for (const fn of listeners) fn();
}

export const gameKeyOf = (game: Game) => `${game.platform}:${game.id}`;
export function cachedAnalysis(gameKey: string): GameAnalysis | null {
  return memory.get(gameKey) ?? null;
}
export function jobState(gameKey: string): JobState | null {
  const job = jobs.get(gameKey);
  return job ? { done: job.done, total: job.total, error: job.error } : null;
}
export function allCachedAnalyses(): GameAnalysis[] {
  return [...memory.values()];
}

/** Load every stored analysis into memory (for the weakness snapshot). */
export async function hydrateAnalyses(): Promise<void> {
  const stored = await loadAllAnalyses(ANALYSIS_DEPTH);
  for (const a of stored) if (!memory.has(a.gameKey)) memory.set(a.gameKey, a);
  if (stored.length) emit();
}

/** Fetch one game's analysis from memory/store without running the engine. */
export async function peekAnalysis(gameKey: string): Promise<GameAnalysis | null> {
  const hit = memory.get(gameKey);
  if (hit) return hit;
  const stored = await loadAnalysis(gameKey, ANALYSIS_DEPTH);
  if (stored) {
    memory.set(gameKey, stored);
    emit();
  }
  return stored;
}

function terminalEval(fen: string): PositionEval | null {
  const chess = new Chess(fen);
  if (chess.isCheckmate()) {
    // Side to move is checkmated: mate for the other side.
    const whiteToMove = fen.split(' ')[1] === 'w';
    return { cp: null, mate: whiteToMove ? -1 : 1, bestMove: null, pv: [], depth: 0 };
  }
  if (chess.isStalemate() || chess.isDraw() || chess.isInsufficientMaterial()) {
    return { cp: 0, mate: null, bestMove: null, pv: [], depth: 0 };
  }
  return null;
}

/**
 * Analyze a game (or return the cached analysis). Progress and errors are
 * published via jobState + onAnalysisChange. Resolves null if cancelled.
 */
export async function analyzeGame(game: Game, parsed: ParsedGame): Promise<GameAnalysis | null> {
  const key = gameKeyOf(game);
  const existing = await peekAnalysis(key);
  if (existing) return existing;
  const running = jobs.get(key);
  if (running && !running.error) return null; // already running; subscribers will see it land

  const total = parsed.plies.length;
  const job: JobState & { cancelled: boolean } = { done: 0, total, error: null, cancelled: false };
  jobs.set(key, job);
  emit();

  try {
    const evals: PositionEval[] = [];
    for (const ply of parsed.plies) {
      if (job.cancelled) {
        jobs.delete(key);
        emit();
        return null;
      }
      const terminal = terminalEval(ply.fen);
      evals.push(terminal ?? (await evaluateFen(ply.fen, ANALYSIS_DEPTH)));
      job.done++;
      emit();
    }
    if (job.cancelled) {
      jobs.delete(key);
      emit();
      return null;
    }
    const analysis = buildAnalysis(game, parsed, evals, ANALYSIS_DEPTH);
    memory.set(key, analysis);
    jobs.delete(key);
    emit();
    void saveAnalysis(analysis);
    return analysis;
  } catch (err) {
    job.error = err instanceof Error ? err.message : 'Engine analysis failed.';
    job.done = 0;
    emit();
    // Keep the error visible until the next attempt; clear after a while.
    window.setTimeout(() => {
      if (jobs.get(key) === job && job.error) {
        jobs.delete(key);
        emit();
      }
    }, 30_000);
    return null;
  }
}

export function cancelAnalysis(gameKey: string): void {
  const job = jobs.get(gameKey);
  if (job) {
    job.cancelled = true;
    stopSearch();
  }
}
