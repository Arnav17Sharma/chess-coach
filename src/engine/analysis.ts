import { Chess } from 'chess.js';
import type { Game } from '../types';
import type { ParsedGame } from '../viewer';
import type { GameAnalysis, MoveClass, MoveJudgement, Phase, PositionEval } from './types';

/**
 * Pure analysis math: win probability, move classification, accuracy,
 * game phases and weakness aggregation. No engine or DOM access here.
 *
 * Classification thresholds (win-probability points given up by the mover,
 * same scale Lichess uses): inaccuracy >= 10, mistake >= 20, blunder >= 30.
 * The first 8 plies (moves 1-4, opening book territory) and moves in
 * already-decided positions are excluded from stats.
 */
export const THRESHOLDS: Record<MoveClass, number> = {
  inaccuracy: 10,
  mistake: 20,
  blunder: 30,
};
export const BOOK_PLIES = 8;

/** Win probability (0-100) for White from an eval. */
export function whiteWinProb(ev: PositionEval): number {
  if (ev.mate != null) {
    if (ev.mate > 0) return 100;
    if (ev.mate < 0) return 0;
    return 50; // mate 0 only from terminal synthesis; caller handles sign
  }
  const cp = ev.cp ?? 0;
  // Lichess sigmoid: 50 + 50 * (2 / (1 + exp(-0.00368208 * cp)) - 1)
  return 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * cp)) - 1);
}

/** Human label: "+1.2", "-0.4", "M3", "-M2", "0.0". White's perspective. */
export function evalLabel(ev: PositionEval): string {
  if (ev.mate != null && ev.mate !== 0) return ev.mate > 0 ? `M${ev.mate}` : `-M${-ev.mate}`;
  const pawns = (ev.cp ?? 0) / 100;
  return `${pawns > 0 ? '+' : ''}${pawns.toFixed(1)}`;
}

/** Convert a UCI move to SAN in the given position; null if illegal. */
export function uciToSan(fen: string, uci: string | null): string | null {
  if (!uci || uci.length < 4) return null;
  try {
    const chess = new Chess(fen);
    const move = chess.move({
      from: uci.slice(0, 2),
      to: uci.slice(2, 4),
      promotion: uci[4] as 'q' | 'r' | 'b' | 'n' | undefined,
    });
    return move.san;
  } catch {
    return null;
  }
}

/** Convert a UCI principal variation to SAN moves (stops at first illegal). */
export function pvToSan(fen: string, pv: string[], max = 8): string[] {
  const chess = new Chess(fen);
  const sans: string[] = [];
  for (const uci of pv.slice(0, max)) {
    try {
      const move = chess.move({
        from: uci.slice(0, 2),
        to: uci.slice(2, 4),
        promotion: uci[4] as 'q' | 'r' | 'b' | 'n' | undefined,
      });
      sans.push(move.san);
    } catch {
      break;
    }
  }
  return sans;
}

const PIECE_VALUES: Record<string, number> = { p: 1, n: 3, b: 3, r: 5, q: 9 };

/**
 * Phase rule: opening = first 8 moves (ply <= 16). Endgame = queens are off
 * OR total non-pawn material (both sides, N3 B3 R5 Q9) is <= 26.
 * Everything else is middlegame.
 */
export function phaseOf(fen: string, ply: number): Phase {
  if (ply <= 16) return 'opening';
  const board = fen.split(' ')[0];
  let material = 0;
  let queens = 0;
  for (const ch of board) {
    const lower = ch.toLowerCase();
    if (lower === 'q') queens++;
    if (lower !== 'p' && lower !== 'k' && PIECE_VALUES[lower]) material += PIECE_VALUES[lower];
  }
  if (queens === 0 || material <= 26) return 'endgame';
  return 'middlegame';
}

function classify(winLoss: number): MoveClass | null {
  if (winLoss >= THRESHOLDS.blunder) return 'blunder';
  if (winLoss >= THRESHOLDS.mistake) return 'mistake';
  if (winLoss >= THRESHOLDS.inaccuracy) return 'inaccuracy';
  return null;
}

/** Lichess per-move accuracy from win-probability loss. */
function moveAccuracy(winLoss: number): number {
  const acc = 103.1668 * Math.exp(-0.04354 * winLoss) - 3.1669;
  return Math.max(0, Math.min(100, acc));
}

/** Build the full GameAnalysis from per-position evals. */
export function buildAnalysis(
  game: Game,
  parsed: ParsedGame,
  evals: PositionEval[],
  depth: number,
): GameAnalysis {
  const moves: MoveJudgement[] = [];
  const counts: Record<MoveClass, number> = { inaccuracy: 0, mistake: 0, blunder: 0 };
  let accuracySum = 0;
  let accuracyCount = 0;

  for (let ply = 1; ply <= parsed.sans.length; ply++) {
    const moverIsWhite = ply % 2 === 1;
    const mine = (game.color === 'white') === moverIsWhite;
    const before = whiteWinProb(evals[ply - 1]);
    const after = whiteWinProb(evals[ply]);
    const moverBefore = moverIsWhite ? before : 100 - before;
    const moverAfter = moverIsWhite ? after : 100 - after;
    const winLoss = Math.max(0, moverBefore - moverAfter);

    // Excluded: opening book, already lost, or still winning comfortably.
    const excluded =
      ply <= BOOK_PLIES ||
      moverBefore <= 3 ||
      (moverBefore >= 97 && moverAfter >= 90);
    const cls = excluded ? null : classify(winLoss);

    const judgement: MoveJudgement = {
      ply,
      san: parsed.sans[ply - 1],
      mine,
      phase: phaseOf(parsed.plies[ply - 1].fen, ply),
      winLoss: Math.round(winLoss * 10) / 10,
      cls,
      excluded,
      bestSan: uciToSan(parsed.plies[ply - 1].fen, evals[ply - 1].bestMove),
    };
    moves.push(judgement);

    if (mine && !excluded) {
      if (cls) counts[cls]++;
      accuracySum += moveAccuracy(winLoss);
      accuracyCount++;
    }
  }

  const turningPoints = moves
    .filter((m) => m.mine && !m.excluded && m.winLoss >= THRESHOLDS.inaccuracy)
    .sort((a, b) => b.winLoss - a.winLoss)
    .slice(0, 3);

  return {
    gameKey: `${game.platform}:${game.id}`,
    platform: game.platform,
    format: game.format,
    color: game.color,
    opponent: game.opponent,
    date: game.date,
    depth,
    analyzedAt: new Date().toISOString(),
    evals,
    sans: parsed.sans,
    moves,
    accuracy: accuracyCount ? Math.round((accuracySum / accuracyCount) * 10) / 10 : null,
    counts,
    turningPoints,
  };
}

/* ---------------- Weakness aggregation over analyzed games ---------------- */

export interface WeaknessSnapshot {
  games: number;
  byFormat: Record<string, { games: number; blundersPerGame: number; mistakesPerGame: number; accuracy: number | null }>;
  byPhase: Record<Phase, { blunders: number; mistakes: number; inaccuracies: number; moves: number }>;
  /** Phase with the most blunders per counted move, if any blunders exist. */
  worstPhase: Phase | null;
}

export function aggregateWeakness(analyses: GameAnalysis[]): WeaknessSnapshot {
  const byFormat: WeaknessSnapshot['byFormat'] = {};
  const byPhase: WeaknessSnapshot['byPhase'] = {
    opening: { blunders: 0, mistakes: 0, inaccuracies: 0, moves: 0 },
    middlegame: { blunders: 0, mistakes: 0, inaccuracies: 0, moves: 0 },
    endgame: { blunders: 0, mistakes: 0, inaccuracies: 0, moves: 0 },
  };
  const accByFormat: Record<string, { sum: number; n: number }> = {};

  for (const a of analyses) {
    const f = (byFormat[a.format] ??= { games: 0, blundersPerGame: 0, mistakesPerGame: 0, accuracy: null });
    f.games++;
    f.blundersPerGame += a.counts.blunder;
    f.mistakesPerGame += a.counts.mistake;
    if (a.accuracy != null) {
      const acc = (accByFormat[a.format] ??= { sum: 0, n: 0 });
      acc.sum += a.accuracy;
      acc.n++;
    }
    for (const m of a.moves) {
      if (!m.mine || m.excluded) continue;
      const p = byPhase[m.phase];
      p.moves++;
      if (m.cls === 'blunder') p.blunders++;
      else if (m.cls === 'mistake') p.mistakes++;
      else if (m.cls === 'inaccuracy') p.inaccuracies++;
    }
  }
  for (const [format, f] of Object.entries(byFormat)) {
    f.blundersPerGame = Math.round((f.blundersPerGame / f.games) * 100) / 100;
    f.mistakesPerGame = Math.round((f.mistakesPerGame / f.games) * 100) / 100;
    const acc = accByFormat[format];
    f.accuracy = acc ? Math.round((acc.sum / acc.n) * 10) / 10 : null;
  }

  let worstPhase: Phase | null = null;
  let worstRate = 0;
  for (const phase of Object.keys(byPhase) as Phase[]) {
    const p = byPhase[phase];
    if (p.moves >= 10 && p.blunders > 0) {
      const rate = p.blunders / p.moves;
      if (rate > worstRate) {
        worstRate = rate;
        worstPhase = phase;
      }
    }
  }

  return { games: analyses.length, byFormat, byPhase, worstPhase };
}
