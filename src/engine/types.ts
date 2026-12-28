import type { Format, Platform } from '../types';

/**
 * Engine analysis types (v0.2b).
 *
 * Stockfish (lite, single-threaded WASM) runs in a Web Worker — see
 * stockfish.ts. Every position of a game is evaluated once; the eval after
 * move N is the eval before move N+1, so classification reuses it.
 */

/** Default search depth per position (with a per-position time cap). */
export const ANALYSIS_DEPTH = 14;
/** Soft cap per position: send `stop` after this and keep the latest info. */
export const POSITION_CAP_MS = 700;

export interface PositionEval {
  /** Centipawns from White's perspective; null when mate is forced. */
  cp: number | null;
  /** Mate in N from White's perspective (negative = Black mates). */
  mate: number | null;
  /** Engine's best move in UCI (e.g. "g1f3", "e7e8q"), null if none. */
  bestMove: string | null;
  /** Principal variation in UCI moves. */
  pv: string[];
  /** Depth actually reached. */
  depth: number;
}

export type MoveClass = 'inaccuracy' | 'mistake' | 'blunder';
export type Phase = 'opening' | 'middlegame' | 'endgame';

export interface MoveJudgement {
  /** 1-based ply of the move (move n white = 2n-1, black = 2n). */
  ply: number;
  san: string;
  /** True when Arnav made this move. */
  mine: boolean;
  phase: Phase;
  /** Win-probability points (0-100) the mover gave up with this move. */
  winLoss: number;
  /** Classification, or null for a fine/book/excluded move. */
  cls: MoveClass | null;
  /** Excluded from stats (opening book or already-decided position). */
  excluded: boolean;
  /** Engine's preferred move (SAN) in the position before this move. */
  bestSan: string | null;
}

export interface GameAnalysis {
  /** `${platform}:${game.id}` */
  gameKey: string;
  platform: Platform;
  format: Format;
  /** Arnav's color in this game. */
  color: 'white' | 'black';
  opponent: string;
  date: string;
  depth: number;
  analyzedAt: string;
  /** One entry per position, starting position first (plies + 1 entries). */
  evals: PositionEval[];
  sans: string[];
  moves: MoveJudgement[];
  /** Lichess-style accuracy estimate (0-100) for Arnav's counted moves. */
  accuracy: number | null;
  counts: Record<MoveClass, number>;
  /** Biggest win-probability losses among Arnav's counted moves, worst first. */
  turningPoints: MoveJudgement[];
}
