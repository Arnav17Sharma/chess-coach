import { whiteWinProb } from '../engine/analysis';
import type { GameAnalysis, MoveClass, PositionEval } from '../engine/types';
import type { Format, Platform } from '../types';
import { explainMove, fensFromSans, type MoveExplanation, type ThemeId } from './themes';

/**
 * Retry puzzles from Arnav's own analyzed mistakes/blunders.
 *
 * A puzzle is the position BEFORE his classified error; the solution is
 * the engine's best move. Acceptance: exact best move, OR a move whose
 * engine-evaluated win-probability loss vs the best achievable is within
 * ACCEPT_WIN_LOSS points (checked with Stockfish on demand). His game
 * move cost >= 20 points by construction, so the tolerance never accepts
 * the original mistake.
 */
export const ACCEPT_WIN_LOSS = 5;

export interface Puzzle {
  id: string;
  gameKey: string;
  ply: number;
  fen: string;
  color: 'white' | 'black';
  playedSan: string;
  bestUci: string;
  bestSan: string | null;
  pv: string[];
  cls: MoveClass;
  winLoss: number;
  opponent: string;
  format: Format;
  platform: Platform;
  date: string;
  /** Win probability (0-100) for Arnav in the puzzle position, best play. */
  bestWinProb: number;
  explanation: MoveExplanation | null;
  theme: ThemeId;
  /** True when sourced from inaccuracies because errors were scarce. */
  fromInaccuracy: boolean;
}

/**
 * Collect puzzles from analyzed games: mistakes + blunders first
 * (worst first). If fewer than 5 exist, top up with inaccuracies,
 * labelled as easier. Unsolved puzzles sort before solved ones.
 */
export function collectPuzzles(
  analyses: GameAnalysis[],
  progress: PuzzleProgress,
  clocksByGame: Map<string, { clocks: (number | null)[] | null; baseSeconds: number | null }> = new Map(),
): Puzzle[] {
  const errors: Puzzle[] = [];
  const inaccuracies: Puzzle[] = [];
  for (const a of analyses) {
    const fens = fensFromSans(a.sans);
    const clockCtx = clocksByGame.get(a.gameKey);
    for (const m of a.moves) {
      if (!m.mine || m.excluded || !m.cls) continue;
      const fen = fens[m.ply - 1];
      const evalBefore = a.evals[m.ply - 1];
      if (!fen || !evalBefore.bestMove) continue;
      const explanation = explainMove(a, m.ply, {
        fens,
        clocks: clockCtx?.clocks ?? null,
        baseSeconds: clockCtx?.baseSeconds ?? null,
      });
      const whiteWin = whiteWinProb(evalBefore);
      const puzzle: Puzzle = {
        id: `${a.gameKey}:${m.ply}`,
        gameKey: a.gameKey,
        ply: m.ply,
        fen,
        color: a.color,
        playedSan: m.san,
        bestUci: evalBefore.bestMove,
        bestSan: m.bestSan,
        pv: evalBefore.pv,
        cls: m.cls,
        winLoss: m.winLoss,
        opponent: a.opponent,
        format: a.format,
        platform: a.platform,
        date: a.date,
        bestWinProb: a.color === 'white' ? whiteWin : 100 - whiteWin,
        explanation,
        theme: explanation?.primaryTheme ?? 'no-theme',
        fromInaccuracy: m.cls === 'inaccuracy',
      };
      (m.cls === 'inaccuracy' ? inaccuracies : errors).push(puzzle);
    }
  }
  const byWorst = (x: Puzzle, y: Puzzle) => y.winLoss - x.winLoss;
  errors.sort(byWorst);
  inaccuracies.sort(byWorst);
  const all = errors.length >= 5 ? errors : [...errors, ...inaccuracies];
  return all.sort((x, y) => {
    const xs = progress.results[x.id]?.solved ? 1 : 0;
    const ys = progress.results[y.id]?.solved ? 1 : 0;
    return xs - ys || byWorst(x, y);
  });
}

/**
 * Judge a submitted move. `evalAfter` is the engine eval of the position
 * after the submitted move (White's perspective), or null when the move
 * matches the best move / delivers checkmate and no engine check is needed.
 */
export function judgePuzzleMove(
  puzzle: Puzzle,
  submittedUci: string,
  evalAfter: PositionEval | null,
  submittedIsCheckmate: boolean,
): { accepted: boolean; winLoss: number | null; exact: boolean } {
  if (submittedUci === puzzle.bestUci) return { accepted: true, winLoss: 0, exact: true };
  if (submittedIsCheckmate) return { accepted: true, winLoss: 0, exact: false };
  if (!evalAfter) return { accepted: false, winLoss: null, exact: false };
  const whiteWin = whiteWinProb(evalAfter);
  const myWin = puzzle.color === 'white' ? whiteWin : 100 - whiteWin;
  const winLoss = Math.max(0, puzzle.bestWinProb - myWin);
  return { accepted: winLoss <= ACCEPT_WIN_LOSS, winLoss: Math.round(winLoss * 10) / 10, exact: false };
}

/* ---------------- progress persistence ---------------- */

export interface PuzzleResult {
  attempts: number;
  solved: boolean;
  revealed: boolean;
  lastAt: string;
}

export interface PuzzleProgress {
  results: Record<string, PuzzleResult>;
  streak: number;
  bestStreak: number;
}

const LS_KEY = 'chess-coach-puzzles-v1';

export function loadPuzzleProgress(): PuzzleProgress {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as PuzzleProgress;
      if (parsed && typeof parsed === 'object' && parsed.results) return parsed;
    }
  } catch {
    // fall through to fresh progress
  }
  return { results: {}, streak: 0, bestStreak: 0 };
}

export function savePuzzleProgress(progress: PuzzleProgress): void {
  try {
    localStorage.setItem(LS_KEY, JSON.stringify(progress));
  } catch {
    // Storage full/unavailable — progress is best-effort.
  }
}

export function recordAttempt(progress: PuzzleProgress, id: string, outcome: 'solved' | 'wrong' | 'revealed'): PuzzleProgress {
  const prev = progress.results[id] ?? { attempts: 0, solved: false, revealed: false, lastAt: '' };
  const next: PuzzleProgress = {
    results: { ...progress.results },
    streak: progress.streak,
    bestStreak: progress.bestStreak,
  };
  next.results[id] = {
    attempts: prev.attempts + (outcome === 'revealed' ? 0 : 1),
    solved: prev.solved || outcome === 'solved',
    revealed: prev.revealed || outcome === 'revealed',
    lastAt: new Date().toISOString(),
  };
  if (outcome === 'solved' && !prev.solved) {
    next.streak = progress.streak + 1;
    next.bestStreak = Math.max(progress.bestStreak, next.streak);
  } else if (outcome === 'revealed' && !prev.solved) {
    next.streak = 0;
  }
  return next;
}
