import type { Game } from '../types';

/**
 * v0.2 seam: a Stockfish (WASM) Web Worker will implement this interface.
 * The dashboard already stores each game's PGN/move list, so analysis can
 * run over fetched games without changing the data layer.
 */
export interface MoveEval {
  /** Centipawns from White's perspective; null when mate is forced. */
  cp: number | null;
  /** Mate in N from White's perspective (negative = Black mates). */
  mate: number | null;
  bestMove: string | null;
}

export interface GameAnalysis {
  gameId: string;
  /** One entry per position, starting position first. */
  evals: MoveEval[];
}

export interface EngineAnalyzer {
  analyze(game: Game, depth: number): Promise<GameAnalysis>;
}
