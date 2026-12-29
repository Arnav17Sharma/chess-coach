import { Chess } from 'chess.js';
import { evalLabel, pvToSan, whiteWinProb } from '../engine/analysis';
import type { GameAnalysis, MoveJudgement } from '../engine/types';

/**
 * Coach explanations (v0.3): grounded heuristic detectors over the board
 * plus the engine's principal variation. No LLM, no invented reasons —
 * every sentence names a square, a piece, an attacker/defender, a PV move
 * or an eval swing that was actually verified in the position. When no
 * detector fires, the explanation says so plainly and falls back to the
 * eval swing + best move.
 *
 * Detectors (in priority order):
 *  - missed-mate / mate-threat / back-rank: mate score in the evals/PV,
 *    or a mate-in-1 that was available.
 *  - hung-piece: after the move, a mover piece can be captured for net
 *    material (SEE > 0) and either the opponent PV captures it or it
 *    only became hanging with this move.
 *  - missed-free-piece: opponent piece was hanging (SEE > 0), the engine
 *    best move captured it, the mover played elsewhere.
 *  - fork / missed-fork: a move after which the moved piece attacks two
 *    targets worth >= 3 (or king + piece), verified on the attack map.
 *  - pin / skewer (allowed or missed): exact line patterns — a piece
 *    pinned to king/queen by a slider, or a checking slider whose PV
 *    wins the piece behind the king.
 *  - king-safety: opponent PV is a checking sequence (>= 2 checks in
 *    their first 3 PV moves), or the move stripped the pawn shield /
 *    moved the king and the PV starts with check.
 *  - missed-winning-tactic: mover was winning (>= 75% win chance) and
 *    let a big chunk slip with no sharper theme.
 *  - opening-principle (first 10 moves, conservative): queen out early
 *    and chased in the PV, same piece moved 3+ times, or best move
 *    developed/castled while the played move did neither.
 *  - endgame-technique: endgame phase error; king-activity hint only
 *    when the best move was a king move toward the centre/passed pawn.
 *  - no-theme: honest fallback.
 * Clock pressure is a contributing tag only, when real clock data exists
 * (Chess.com [%clk] tags / Lichess clocks) and the mover had < 15s or
 * < 10% of base time left after the move.
 */

export type ThemeId =
  | 'missed-mate'
  | 'mate-threat'
  | 'back-rank'
  | 'hung-piece'
  | 'missed-free-piece'
  | 'fork'
  | 'missed-fork'
  | 'pin'
  | 'skewer'
  | 'king-safety'
  | 'missed-winning-tactic'
  | 'opening-principle'
  | 'endgame-technique'
  | 'no-theme';

export const THEME_LABEL: Record<ThemeId, string> = {
  'missed-mate': 'Missed checkmate',
  'mate-threat': 'Allowed a mating attack',
  'back-rank': 'Back-rank weakness',
  'hung-piece': 'Hung a piece',
  'missed-free-piece': 'Missed a free piece',
  fork: 'Walked into a fork',
  'missed-fork': 'Missed a fork',
  pin: 'Pin',
  skewer: 'Skewer',
  'king-safety': 'King safety',
  'missed-winning-tactic': 'Let a winning position slip',
  'opening-principle': 'Opening principles',
  'endgame-technique': 'Endgame technique',
  'no-theme': 'No single tactic',
};

export const THEME_TRAINING: Record<ThemeId, string> = {
  'missed-mate': 'When you are winning, check every check first — checks, captures, threats, in that order.',
  'mate-threat': 'Before moving, ask: what checks does my opponent have next move?',
  'back-rank': 'Make luft (a pawn escape square for your king) before your back rank gets crowded.',
  'hung-piece': 'Before every move, scan: what did their last move attack, and is it defended?',
  'missed-free-piece': 'After their move, look for undefended pieces — checks, captures, threats on every turn.',
  fork: 'Watch squares where one knight/pawn move attacks two of your pieces at once, especially near your king.',
  'missed-fork': 'Look for knight and pawn moves that attack two things at once — forks win material at your level.',
  pin: 'Notice pieces lined up with your king or queen behind them; break pins early or defend the pinned piece.',
  skewer: 'Keep king and queen/rook off the same file, rank and diagonal as enemy sliders.',
  'king-safety': 'Castle early and keep the pawns in front of your king at home unless you have a concrete reason.',
  'missed-winning-tactic': 'When winning, slow down: trade pieces, avoid counterplay, and look for the forcing move.',
  'opening-principle': 'Develop knights and bishops, castle, connect rooks — one new piece per move in the opening.',
  'endgame-technique': 'In endgames the king is a fighting piece: centralise it and push passed pawns with support.',
  'no-theme': 'Review these positions with the engine line — small eval leaks add up.',
};

export interface MoveExplanation {
  ply: number;
  mine: boolean;
  themes: ThemeId[];
  primaryTheme: ThemeId;
  headline: string;
  explanation: string;
  /** Opponent's best reply (SAN) after the played move, from the PV. */
  opponentReplySan: string | null;
  bestSan: string | null;
  /** Grounded one-line reason the best move helps, or null. */
  bestWhy: string | null;
  clockPressure: { secondsLeft: number; baseSeconds: number | null } | null;
}

export interface ExplainContext {
  /** FEN per position (plies + 1). Reconstructed from SANs if omitted. */
  fens?: string[];
  /** Seconds remaining after each ply, when the source provides clocks. */
  clocks?: (number | null)[] | null;
  baseSeconds?: number | null;
}

/* ---------------- board helpers ---------------- */

type Color = 'w' | 'b';
const VALUES: Record<string, number> = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 100 };
const NAMES: Record<string, string> = {
  p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king',
};
const other = (c: Color): Color => (c === 'w' ? 'b' : 'w');
const fileOf = (sq: string) => sq.charCodeAt(0) - 97;
const rankOf = (sq: string) => sq.charCodeAt(1) - 49;
const sqName = (f: number, r: number) => `${'abcdefgh'[f]}${r + 1}`;
const onBoard = (f: number, r: number) => f >= 0 && f < 8 && r >= 0 && r < 8;

interface PieceOn {
  square: string;
  type: string;
  color: Color;
}

function piecesOf(fen: string): PieceOn[] {
  const chess = new Chess(fen);
  const out: PieceOn[] = [];
  for (const row of chess.board()) {
    for (const sq of row) {
      if (sq) out.push({ square: sq.square, type: sq.type, color: sq.color });
    }
  }
  return out;
}

function pieceAt(fen: string, square: string): PieceOn | null {
  return piecesOf(fen).find((p) => p.square === square) ?? null;
}

/** Squares of `color` pieces attacking `square` (chess.js attack map). */
function attackersOf(fen: string, square: string, color: Color): string[] {
  try {
    return new Chess(fen).attackers(square as never, color) as unknown as string[];
  } catch {
    return [];
  }
}

/**
 * Static exchange evaluation (SEE-lite) for a capture on `square` by
 * `attackerColor`: net material the attacker wins if both sides keep
 * capturing with their cheapest piece. Own attack generation on a board
 * array, so x-rays appear as pieces are removed. Pins/checks ignored.
 */
export function seeCapture(fen: string, square: string, attackerColor: Color): number {
  type Cell = { type: string; color: Color } | null;
  const board: Cell[][] = Array.from({ length: 8 }, () => Array<Cell>(8).fill(null));
  for (const p of piecesOf(fen)) board[rankOf(p.square)][fileOf(p.square)] = { type: p.type, color: p.color };
  const tf = fileOf(square);
  const tr = rankOf(square);
  if (!board[tr][tf]) return 0;

  const attackers = (color: Color): { f: number; r: number; type: string }[] => {
    const out: { f: number; r: number; type: string }[] = [];
    const pawnDir = color === 'w' ? 1 : -1;
    for (const df of [-1, 1]) {
      const f = tf - df;
      const r = tr - pawnDir;
      if (onBoard(f, r) && board[r][f]?.type === 'p' && board[r][f]?.color === color) out.push({ f, r, type: 'p' });
    }
    for (const [df, dr] of [[1, 2], [2, 1], [-1, 2], [-2, 1], [1, -2], [2, -1], [-1, -2], [-2, -1]]) {
      const f = tf + df;
      const r = tr + dr;
      if (onBoard(f, r) && board[r][f]?.type === 'n' && board[r][f]?.color === color) out.push({ f, r, type: 'n' });
    }
    for (let df = -1; df <= 1; df++) {
      for (let dr = -1; dr <= 1; dr++) {
        if (!df && !dr) continue;
        const f = tf + df;
        const r = tr + dr;
        if (onBoard(f, r) && board[r][f]?.type === 'k' && board[r][f]?.color === color) out.push({ f, r, type: 'k' });
      }
    }
    const rays: [number, number, string[]][] = [
      [1, 0, ['r', 'q']], [-1, 0, ['r', 'q']], [0, 1, ['r', 'q']], [0, -1, ['r', 'q']],
      [1, 1, ['b', 'q']], [1, -1, ['b', 'q']], [-1, 1, ['b', 'q']], [-1, -1, ['b', 'q']],
    ];
    for (const [df, dr, types] of rays) {
      let f = tf + df;
      let r = tr + dr;
      while (onBoard(f, r)) {
        const cell = board[r][f];
        if (cell) {
          if (cell.color === color && types.includes(cell.type)) out.push({ f, r, type: cell.type });
          break;
        }
        f += df;
        r += dr;
      }
    }
    return out.sort((a, b) => VALUES[a.type] - VALUES[b.type]);
  };

  const gains: number[] = [];
  let side = attackerColor;
  let capturedValue = VALUES[board[tr][tf]!.type];
  for (;;) {
    const atks = attackers(side);
    if (!atks.length) break;
    const atk = atks[0];
    gains.push(capturedValue);
    capturedValue = VALUES[atk.type];
    board[atk.r][atk.f] = null;
    board[tr][tf] = { type: atk.type, color: side };
    side = other(side);
    if (gains.length > 16) break;
  }
  // Fold back: each side may stop capturing if it loses material.
  for (let i = gains.length - 1; i > 0; i--) {
    gains[i - 1] -= Math.max(0, gains[i]);
  }
  return gains.length ? gains[0] : 0;
}

interface VerboseMove {
  san: string;
  from: string;
  to: string;
  piece: string;
  captured?: string;
  color: Color;
  flags: string;
}

function playUci(fen: string, uci: string | null | undefined): { move: VerboseMove; fenAfter: string } | null {
  if (!uci || uci.length < 4) return null;
  try {
    const chess = new Chess(fen);
    const move = chess.move({
      from: uci.slice(0, 2),
      to: uci.slice(2, 4),
      promotion: uci[4] as 'q' | 'r' | 'b' | 'n' | undefined,
    });
    return { move: move as unknown as VerboseMove, fenAfter: chess.fen() };
  } catch {
    return null;
  }
}

function playSan(fen: string, san: string): { move: VerboseMove; fenAfter: string } | null {
  try {
    const chess = new Chess(fen);
    const move = chess.move(san);
    return { move: move as unknown as VerboseMove, fenAfter: chess.fen() };
  } catch {
    return null;
  }
}

/** Reconstruct position FENs from a SAN list (standard start position). */
export function fensFromSans(sans: string[]): string[] {
  const chess = new Chess();
  const fens = [chess.fen()];
  for (const san of sans) {
    try {
      chess.move(san);
    } catch {
      break;
    }
    fens.push(chess.fen());
  }
  return fens;
}

/** Double-attack targets created by `move` landing on its `to` square. */
function forkTargets(fenAfter: string, move: VerboseMove): PieceOn[] {
  const targets: PieceOn[] = [];
  for (const p of piecesOf(fenAfter)) {
    if (p.color === move.color) continue;
    if (p.type !== 'k' && VALUES[p.type] < 3) continue;
    if (attackersOf(fenAfter, p.square, move.color).includes(move.to)) targets.push(p);
  }
  return targets;
}

interface Pin {
  pinned: PieceOn;
  pinner: PieceOn;
  behind: PieceOn;
}

/** Pieces of `color` pinned to their king/queen by an enemy slider. */
function pinsOn(fen: string, color: Color): Pin[] {
  const pieces = piecesOf(fen);
  const bySquare = new Map(pieces.map((p) => [p.square, p]));
  const pins: Pin[] = [];
  for (const behind of pieces) {
    if (behind.color !== color || (behind.type !== 'k' && behind.type !== 'q')) continue;
    const bf = fileOf(behind.square);
    const br = rankOf(behind.square);
    const dirs: [number, number, string[]][] = [
      [1, 0, ['r', 'q']], [-1, 0, ['r', 'q']], [0, 1, ['r', 'q']], [0, -1, ['r', 'q']],
      [1, 1, ['b', 'q']], [1, -1, ['b', 'q']], [-1, 1, ['b', 'q']], [-1, -1, ['b', 'q']],
    ];
    for (const [df, dr, types] of dirs) {
      let f = bf + df;
      let r = br + dr;
      let first: PieceOn | null = null;
      while (onBoard(f, r)) {
        const p = bySquare.get(sqName(f, r));
        if (p) {
          if (!first) {
            if (p.color !== color) break;
            first = p;
          } else {
            if (p.color !== color && types.includes(p.type)) {
              pins.push({ pinned: first, pinner: p, behind });
            }
            break;
          }
        }
        f += df;
        r += dr;
      }
    }
  }
  return pins;
}

function isPassedPawn(fen: string, pawn: PieceOn): boolean {
  const f = fileOf(pawn.square);
  const r = rankOf(pawn.square);
  for (const p of piecesOf(fen)) {
    if (p.type !== 'p' || p.color === pawn.color) continue;
    if (Math.abs(fileOf(p.square) - f) > 1) continue;
    if (pawn.color === 'w' ? rankOf(p.square) > r : rankOf(p.square) < r) return false;
  }
  return true;
}

/* ---------------- explanation ---------------- */

interface Ctx {
  analysis: GameAnalysis;
  judgement: MoveJudgement;
  fens: string[];
  fenBefore: string;
  fenAfter: string;
  mover: Color;
  opp: Color;
  played: VerboseMove | null;
  bestUci: string | null;
  bestSan: string | null;
  /** Engine PV (UCI) from the position before the move. */
  pvBefore: string[];
  /** Engine PV (UCI) from the position after the move (opponent to move). */
  pvAfter: string[];
  oppReplySan: string | null;
  moverWinBefore: number;
  moverWinAfter: number;
  /** Subject / possessive for the mover: You/your or They/their. */
  subj: string;
  poss: string;
  oppSubj: string;
}

function evalForMover(ctx: Ctx, which: 'before' | 'after'): string {
  const ev = ctx.analysis.evals[which === 'before' ? ctx.judgement.ply - 1 : ctx.judgement.ply];
  if (ev.mate != null && ev.mate !== 0) {
    const moverMates = (ev.mate > 0) === (ctx.mover === 'w');
    return moverMates ? `mate in ${Math.abs(ev.mate)} for ${ctx.subj.toLowerCase() === 'you' ? 'you' : 'them'}` : `mate in ${Math.abs(ev.mate)} against ${ctx.poss === 'your' ? 'you' : 'them'}`;
  }
  const cp = (ev.cp ?? 0) * (ctx.mover === 'w' ? 1 : -1);
  const pawns = cp / 100;
  return `${pawns > 0 ? '+' : ''}${pawns.toFixed(1)} for ${ctx.poss === 'your' ? 'you' : 'them'}`;
}

/** Grounded reason the engine's best move helps, or null. */
function bestMoveWhy(ctx: Ctx): string | null {
  const best = playUci(ctx.fenBefore, ctx.bestUci);
  if (!best) return null;
  const { move, fenAfter } = best;
  const chessAfter = new Chess(fenAfter);
  if (chessAfter.isCheckmate()) return 'it is checkmate';
  if (move.captured && seeCapture(ctx.fenBefore, move.to, ctx.mover) > 0) {
    return `it wins the ${NAMES[move.captured]} on ${move.to}`;
  }
  if (move.flags.includes('k') || move.flags.includes('q')) return 'it castles your king to safety';
  // Moves an attacked piece to safety / defends a hanging piece.
  const movedWasHanging = seeCapture(ctx.fenBefore, move.from, ctx.opp) > 0 && VALUES[move.piece] >= 3;
  if (movedWasHanging && seeCapture(fenAfter, move.to, ctx.opp) <= 0) {
    return `it moves the attacked ${NAMES[move.piece]} to safety`;
  }
  for (const p of piecesOf(ctx.fenBefore)) {
    if (p.color !== ctx.mover) continue;
    if (seeCapture(ctx.fenBefore, p.square, ctx.opp) > 0 && seeCapture(fenAfter, p.square, ctx.opp) <= 0) {
      return `it defends the ${NAMES[p.type]} on ${p.square}`;
    }
  }
  const forks = forkTargets(fenAfter, move);
  if (forks.length >= 2) {
    return `it attacks the ${forks.map((t) => `${NAMES[t.type]} on ${t.square}`).join(' and the ')} at once`;
  }
  const newPins = pinsOn(fenAfter, ctx.opp).filter((pin) => pin.pinner.square === move.to);
  if (newPins.length) {
    return `it pins the ${NAMES[newPins[0].pinned.type]} on ${newPins[0].pinned.square} to the ${NAMES[newPins[0].behind.type]}`;
  }
  const homeRank = ctx.mover === 'w' ? '1' : '8';
  if ((move.piece === 'n' || move.piece === 'b') && move.from[1] === homeRank) {
    return 'it develops a piece toward the centre';
  }
  if (move.san.includes('+')) return 'it gives check and keeps the initiative';
  if (move.piece === 'k' && ctx.judgement.phase === 'endgame') return 'it brings the king into the fight';
  return null;
}

function hangingPieces(fen: string, color: Color): { piece: PieceOn; see: number; attackers: string[]; defenders: string[] }[] {
  const out = [];
  for (const p of piecesOf(fen)) {
    if (p.color !== color || p.type === 'k') continue;
    const attackers = attackersOf(fen, p.square, other(color));
    if (!attackers.length) continue;
    const see = seeCapture(fen, p.square, other(color));
    if (see > 0) {
      out.push({ piece: p, see, attackers, defenders: attackersOf(fen, p.square, color) });
    }
  }
  return out.sort((a, b) => b.see - a.see);
}

function attackerPhrase(fen: string, square: string, color: Color, preferSquare?: string): string {
  if (preferSquare) {
    const preferred = pieceAt(fen, preferSquare);
    if (preferred && preferred.color === color) return `the ${NAMES[preferred.type]} on ${preferred.square}`;
  }
  const atks = attackersOf(fen, square, color)
    .map((sq) => pieceAt(fen, sq))
    .filter((p): p is PieceOn => Boolean(p))
    .sort((a, b) => VALUES[a.type] - VALUES[b.type]);
  if (!atks.length) return 'an attacker';
  return `the ${NAMES[atks[0].type]} on ${atks[0].square}`;
}

type Detector = (ctx: Ctx) => { theme: ThemeId; headline: string; explanation: string } | null;

const detectMissedMate: Detector = (ctx) => {
  const before = ctx.analysis.evals[ctx.judgement.ply - 1];
  const after = ctx.analysis.evals[ctx.judgement.ply];
  const mateForMover = before.mate != null && before.mate !== 0 && (before.mate > 0) === (ctx.mover === 'w');
  if (!mateForMover) return null;
  const stillMate = after.mate != null && after.mate !== 0 && (after.mate > 0) === (ctx.mover === 'w');
  if (stillMate) return null;
  const n = Math.abs(before.mate!);
  return {
    theme: 'missed-mate',
    headline: `${ctx.subj} missed checkmate in ${n}`,
    explanation: `The engine had a forced mate in ${n} starting with ${ctx.bestSan ?? 'its top move'}. ${ctx.judgement.san} let ${ctx.poss === 'your' ? 'your opponent' : 'you'} off the hook — the eval fell to ${evalForMover(ctx, 'after')}.`,
  };
};

const detectMateThreat: Detector = (ctx) => {
  const after = ctx.analysis.evals[ctx.judgement.ply];
  const mateAgainst = after.mate != null && after.mate !== 0 && (after.mate > 0) !== (ctx.mover === 'w');
  if (!mateAgainst) return null;
  const n = Math.abs(after.mate!);
  // Back-rank? Simulate the PV to the mating move.
  let fen = ctx.fenAfter;
  let matingMove: VerboseMove | null = null;
  for (const uci of ctx.pvAfter) {
    const step = playUci(fen, uci);
    if (!step) break;
    fen = step.fenAfter;
    if (new Chess(fen).isCheckmate()) {
      matingMove = step.move;
      break;
    }
  }
  const king = piecesOf(ctx.fenAfter).find((p) => p.type === 'k' && p.color === ctx.mover);
  const homeRank = ctx.mover === 'w' ? '1' : '8';
  const backRank =
    matingMove != null &&
    king != null &&
    king.square[1] === homeRank &&
    matingMove.to[1] === homeRank &&
    (matingMove.piece === 'r' || matingMove.piece === 'q');
  const reply = ctx.oppReplySan ? ` ${ctx.oppSubj} start${ctx.oppSubj === 'They' ? '' : 's'} with ${ctx.oppReplySan}.` : '';
  if (backRank) {
    return {
      theme: 'back-rank',
      headline: `${ctx.subj} allowed a back-rank mate`,
      explanation: `${ctx.poss[0].toUpperCase() + ctx.poss.slice(1)} king on ${king!.square} has no escape square, and the engine mates in ${n} on the back rank.${reply} A luft pawn move earlier would have prevented this.`,
    };
  }
  return {
    theme: 'mate-threat',
    headline: `${ctx.subj} allowed a forced mate in ${n}`,
    explanation: `After ${ctx.judgement.san} the engine finds mate in ${n} against ${ctx.poss} king.${reply}`,
  };
};

const detectHungPiece: Detector = (ctx) => {
  const hangingAfter = hangingPieces(ctx.fenAfter, ctx.mover);
  if (!hangingAfter.length) return null;
  const hangingBefore = new Set(hangingPieces(ctx.fenBefore, ctx.mover).map((h) => h.piece.square));
  const pvCaptureSquare = ctx.pvAfter[0]?.slice(2, 4);
  const candidate =
    hangingAfter.find((h) => h.piece.square === pvCaptureSquare) ??
    hangingAfter.find((h) => !hangingBefore.has(h.piece.square) || h.piece.square === ctx.played?.to);
  if (!candidate) return null;
  // Only blame the move if the PV actually takes it, or it newly hangs.
  const pvTakes = candidate.piece.square === pvCaptureSquare;
  if (!pvTakes && hangingBefore.has(candidate.piece.square)) return null;
  const { piece, see, defenders } = candidate;
  const defence = defenders.length
    ? `even though ${defenders.length === 1 ? 'one piece defends' : `${defenders.length} pieces defend`} it, the capture still wins about ${see} point${see === 1 ? '' : 's'} of material`
    : 'nothing defends it';
  return {
    theme: 'hung-piece',
    headline: `${ctx.subj} hung ${ctx.poss} ${NAMES[piece.type]} on ${piece.square}`,
    explanation: `After ${ctx.judgement.san}, ${ctx.poss} ${NAMES[piece.type]} on ${piece.square} is attacked by ${attackerPhrase(ctx.fenAfter, piece.square, ctx.opp, pvTakes ? ctx.pvAfter[0]?.slice(0, 2) : undefined)} and ${defence}.${pvTakes && ctx.oppReplySan ? ` ${ctx.oppSubj} play${ctx.oppSubj === 'They' ? '' : 's'} ${ctx.oppReplySan} and take it.` : ''}`,
  };
};

const detectMissedFreePiece: Detector = (ctx) => {
  const best = playUci(ctx.fenBefore, ctx.bestUci);
  if (!best?.move.captured) return null;
  const see = seeCapture(ctx.fenBefore, best.move.to, ctx.mover);
  if (see <= 0) return null;
  if (ctx.played && ctx.played.to === best.move.to) return null;
  const victim = pieceAt(ctx.fenBefore, best.move.to);
  if (!victim) return null;
  return {
    theme: 'missed-free-piece',
    headline: `${ctx.subj} missed a free ${NAMES[victim.type]} on ${victim.square}`,
    explanation: `${ctx.poss === 'your' ? 'Your opponent' : 'You'} left the ${NAMES[victim.type]} on ${victim.square} capturable for a net gain of about ${see} point${see === 1 ? '' : 's'} — ${ctx.bestSan} takes it. ${ctx.judgement.san} let it escape.`,
  };
};

const detectForkAllowed: Detector = (ctx) => {
  const reply = playUci(ctx.fenAfter, ctx.pvAfter[0]);
  if (!reply) return null;
  const targets = forkTargets(reply.fenAfter, reply.move);
  const hasKing = targets.some((t) => t.type === 'k');
  if (targets.length < 2 || (!hasKing && targets.every((t) => seeCapture(reply.fenAfter, t.square, ctx.opp) <= 0))) return null;
  return {
    theme: 'fork',
    headline: `${ctx.subj} walked into a ${NAMES[reply.move.piece]} fork`,
    explanation: `${ctx.oppSubj} play${ctx.oppSubj === 'They' ? '' : 's'} ${reply.move.san}, and the ${NAMES[reply.move.piece]} on ${reply.move.to} attacks ${targets.map((t) => `the ${NAMES[t.type]} on ${t.square}`).join(' and ')} at the same time — ${ctx.subj.toLowerCase()} can't save both.`,
  };
};

const detectMissedFork: Detector = (ctx) => {
  const best = playUci(ctx.fenBefore, ctx.bestUci);
  if (!best) return null;
  const targets = forkTargets(best.fenAfter, best.move);
  if (targets.length < 2) return null;
  return {
    theme: 'missed-fork',
    headline: `${ctx.subj} missed a ${NAMES[best.move.piece]} fork`,
    explanation: `${ctx.bestSan} attacks ${targets.map((t) => `the ${NAMES[t.type]} on ${t.square}`).join(' and ')} at once. ${ctx.judgement.san} didn't create that double attack.`,
  };
};

const detectPin: Detector = (ctx) => {
  // Pin the mover allowed on their own piece (new pin, PV exploits it).
  const beforePins = new Set(pinsOn(ctx.fenBefore, ctx.mover).map((p) => p.pinned.square));
  for (const pin of pinsOn(ctx.fenAfter, ctx.mover)) {
    if (beforePins.has(pin.pinned.square)) continue;
    const pvAttacksPinned =
      ctx.pvAfter[0]?.slice(2, 4) === pin.pinned.square ||
      attackersOf(ctx.fenAfter, pin.pinned.square, ctx.opp).length > 1;
    if (!pvAttacksPinned && VALUES[pin.pinned.type] < 3) continue;
    return {
      theme: 'pin',
      headline: `${ctx.poss[0].toUpperCase() + ctx.poss.slice(1)} ${NAMES[pin.pinned.type]} on ${pin.pinned.square} is pinned`,
      explanation: `After ${ctx.judgement.san}, the ${NAMES[pin.pinner.type]} on ${pin.pinner.square} pins ${ctx.poss} ${NAMES[pin.pinned.type]} on ${pin.pinned.square} to ${ctx.poss} ${NAMES[pin.behind.type]} — it can't move without exposing the ${NAMES[pin.behind.type]}, so it can be attacked again.`,
    };
  }
  // Pin the mover could have created with the best move.
  const best = playUci(ctx.fenBefore, ctx.bestUci);
  if (best) {
    const pin = pinsOn(best.fenAfter, ctx.opp).find((p) => p.pinner.square === best.move.to);
    if (pin) {
      return {
        theme: 'pin',
        headline: `${ctx.subj} missed a pin`,
        explanation: `${ctx.bestSan} pins the ${NAMES[pin.pinned.type]} on ${pin.pinned.square} to the ${NAMES[pin.behind.type]} behind it. ${ctx.judgement.san} let that chance go.`,
      };
    }
  }
  return null;
};

const detectSkewer: Detector = (ctx) => {
  const skewerInPv = (fen: string, pv: string[], attacker: Color) => {
    const first = playUci(fen, pv[0]);
    if (!first || !['r', 'q', 'b'].includes(first.move.piece) || !first.move.san.includes('+')) return null;
    const second = playUci(first.fenAfter, pv[1]);
    if (!second || second.move.piece !== 'k') return null;
    const third = playUci(second.fenAfter, pv[2]);
    if (!third || third.move.from !== first.move.to || !third.move.captured) return null;
    if (VALUES[third.move.captured] < 3) return null;
    void attacker;
    return { first: first.move, victim: third.move };
  };
  const allowed = skewerInPv(ctx.fenAfter, ctx.pvAfter, ctx.opp);
  if (allowed) {
    return {
      theme: 'skewer',
      headline: `${ctx.subj} allowed a skewer`,
      explanation: `${ctx.oppSubj} check${ctx.oppSubj === 'They' ? '' : 's'} with ${allowed.first.san}; when ${ctx.poss} king steps aside, the ${NAMES[allowed.first.piece]} takes the ${NAMES[allowed.victim.captured!]} on ${allowed.victim.to} behind it.`,
    };
  }
  const missed = skewerInPv(ctx.fenBefore, ctx.pvBefore, ctx.mover);
  if (missed) {
    return {
      theme: 'skewer',
      headline: `${ctx.subj} missed a skewer`,
      explanation: `${missed.first.san} checks the king, and when it moves the ${NAMES[missed.first.piece]} wins the ${NAMES[missed.victim.captured!]} on ${missed.victim.to} behind it.`,
    };
  }
  return null;
};

const detectKingSafety: Detector = (ctx) => {
  // Checking sequence in the opponent PV.
  let fen = ctx.fenAfter;
  let checks = 0;
  const pvSans: string[] = [];
  for (let i = 0; i < Math.min(ctx.pvAfter.length, 5); i++) {
    const step = playUci(fen, ctx.pvAfter[i]);
    if (!step) break;
    if (i % 2 === 0 && step.move.san.includes('+')) checks++;
    pvSans.push(step.move.san);
    fen = step.fenAfter;
  }
  const king = piecesOf(ctx.fenBefore).find((p) => p.type === 'k' && p.color === ctx.mover);
  const shieldPawnMoved =
    ctx.played?.piece === 'p' &&
    king != null &&
    Math.abs(fileOf(ctx.played.from) - fileOf(king.square)) <= 1 &&
    Math.abs(rankOf(ctx.played.from) - rankOf(king.square)) <= 1;
  const kingMoved = ctx.played?.piece === 'k' && !ctx.played.flags.includes('k') && !ctx.played.flags.includes('q');
  if (checks >= 2) {
    return {
      theme: 'king-safety',
      headline: shieldPawnMoved
        ? `${ctx.subj} weakened ${ctx.poss} king's pawn shield`
        : `${ctx.subj} allowed a checking sequence`,
      explanation: `After ${ctx.judgement.san}, ${ctx.poss === 'your' ? 'your opponent' : 'you'} get${ctx.poss === 'your' ? 's' : ''} a run of checks (${pvSans.slice(0, 4).join(' ')}) and ${ctx.poss} king gets dragged around while material falls.`,
    };
  }
  if ((shieldPawnMoved || kingMoved) && pvSans[0]?.includes('+')) {
    return {
      theme: 'king-safety',
      headline: shieldPawnMoved ? `${ctx.subj} weakened ${ctx.poss} king's pawn shield` : `${ctx.subj} exposed ${ctx.poss} king`,
      explanation: `${ctx.judgement.san} ${shieldPawnMoved ? 'moves a pawn that was sheltering the king' : 'walks the king into the open'}, and ${ctx.oppReplySan} comes with check right away.`,
    };
  }
  return null;
};

const detectOpeningPrinciple: Detector = (ctx) => {
  if (ctx.judgement.ply > 20) return null;
  // Queen out early and chased in the PV.
  if (ctx.played?.piece === 'q') {
    const reply = playUci(ctx.fenAfter, ctx.pvAfter[0]);
    if (reply && attackersOf(reply.fenAfter, ctx.played.to, ctx.opp).length > 0 && reply.move.to !== ctx.played.to) {
      const attacker = attackersOf(reply.fenAfter, ctx.played.to, ctx.opp)[0];
      const attackerPiece = attacker ? pieceAt(reply.fenAfter, attacker) : null;
      if (attackerPiece && VALUES[attackerPiece.type] < 9) {
        return {
          theme: 'opening-principle',
          headline: `${ctx.subj} brought the queen out too early`,
          explanation: `${ctx.oppSubj} play${ctx.oppSubj === 'They' ? '' : 's'} ${reply.move.san} and the ${NAMES[attackerPiece.type]} on ${attackerPiece.square} attacks ${ctx.poss} queen, so ${ctx.subj.toLowerCase()} lose${ctx.subj === 'You' ? '' : 's'} a tempo retreating while they develop.`,
        };
      }
    }
  }
  // Same piece moved 3+ times in the first 10 moves.
  if (ctx.played && ctx.judgement.ply <= 20) {
    const sans = ctx.analysis.sans;
    let movesOfPiece = 0;
    let fen = ctx.fens[0];
    for (let ply = 1; ply <= ctx.judgement.ply; ply++) {
      const step = playSan(fen, sans[ply - 1]);
      if (!step) break;
      if (step.move.color === ctx.mover && step.move.piece === ctx.played.piece && step.move.to === ctx.played.from) {
        // piece arrived here earlier; count handled below by square chain
      }
      if (ply === ctx.judgement.ply) movesOfPiece++;
      fen = step.fenAfter;
    }
    // Count mover moves of the same piece type landing/leaving chain is
    // fragile; use a simpler grounded count: mover moves with this piece.
    let samePieceMoves = 0;
    fen = ctx.fens[0];
    for (let ply = 1; ply <= ctx.judgement.ply; ply++) {
      const step = playSan(fen, sans[ply - 1]);
      if (!step) break;
      if (step.move.color === ctx.mover && step.move.piece === ctx.played.piece) samePieceMoves++;
      fen = step.fenAfter;
    }
    void movesOfPiece;
    if (samePieceMoves >= 3 && ctx.played.piece !== 'p' && ctx.played.piece !== 'k') {
      const undeveloped = piecesOf(ctx.fenAfter).filter(
        (p) => p.color === ctx.mover && (p.type === 'n' || p.type === 'b') && p.square[1] === (ctx.mover === 'w' ? '1' : '8'),
      );
      if (undeveloped.length >= 2) {
        return {
          theme: 'opening-principle',
          headline: `${ctx.subj} moved the same ${NAMES[ctx.played.piece]} again`,
          explanation: `That's ${samePieceMoves} moves with the ${NAMES[ctx.played.piece]} in the first ${Math.ceil(ctx.judgement.ply / 2)} moves, while ${undeveloped.length} minor pieces are still on their home squares. One new piece per move develops faster.`,
        };
      }
    }
  }
  // Best move developed/castled, played move did neither.
  const best = playUci(ctx.fenBefore, ctx.bestUci);
  if (best && ctx.played) {
    const homeRank = ctx.mover === 'w' ? '1' : '8';
    const bestDevelops =
      ((best.move.piece === 'n' || best.move.piece === 'b') && best.move.from[1] === homeRank) ||
      best.move.flags.includes('k') || best.move.flags.includes('q');
    const playedDevelops =
      ((ctx.played.piece === 'n' || ctx.played.piece === 'b') && ctx.played.from[1] === homeRank) ||
      ctx.played.flags.includes('k') || ctx.played.flags.includes('q');
    if (bestDevelops && !playedDevelops) {
      return {
        theme: 'opening-principle',
        headline: `${ctx.subj} fell behind in development`,
        explanation: `The engine prefers ${ctx.bestSan} — getting a piece out${best.move.flags.includes('k') || best.move.flags.includes('q') ? ' and the king safe' : ''}. ${ctx.judgement.san} spends the tempo elsewhere while ${ctx.poss === 'your' ? 'your opponent' : 'you'} develop${ctx.poss === 'your' ? 's' : ''}.`,
      };
    }
  }
  return null;
};

const detectMissedWinning: Detector = (ctx) => {
  if (ctx.moverWinBefore < 75) return null;
  return {
    theme: 'missed-winning-tactic',
    headline: `${ctx.subj} let a winning position slip`,
    explanation: `${ctx.subj} ${ctx.subj === 'You' ? 'were' : 'were'} winning (${evalForMover(ctx, 'before')}, ≈${Math.round(ctx.moverWinBefore)}% win chance) and ${ctx.judgement.san} dropped it to ${evalForMover(ctx, 'after')}. The forcing move was ${ctx.bestSan ?? 'the engine choice'}.`,
  };
};

const detectEndgame: Detector = (ctx) => {
  if (ctx.judgement.phase !== 'endgame') return null;
  const best = playUci(ctx.fenBefore, ctx.bestUci);
  if (best?.move.piece === 'k') {
    const passed = piecesOf(ctx.fenBefore).filter((p) => p.type === 'p' && isPassedPawn(ctx.fenBefore, p));
    const ownPassed = passed.find((p) => p.color === ctx.mover);
    const oppPassed = passed.find((p) => p.color === ctx.opp);
    const why = ownPassed
      ? `supporting the passed pawn on ${ownPassed.square}`
      : oppPassed
        ? `getting in front of the passed pawn on ${oppPassed.square}`
        : 'centralising the king';
    return {
      theme: 'endgame-technique',
      headline: `${ctx.poss[0].toUpperCase() + ctx.poss.slice(1)} king was too passive`,
      explanation: `In the endgame the king is a fighting piece: the engine plays ${ctx.bestSan}, ${why}. ${ctx.judgement.san} gave up ≈${Math.round(ctx.judgement.winLoss)}% win chance.`,
    };
  }
  return {
    theme: 'endgame-technique',
    headline: `Endgame slip`,
    explanation: `No single tactic — endgame technique. The eval went from ${evalForMover(ctx, 'before')} to ${evalForMover(ctx, 'after')} after ${ctx.judgement.san}; the engine prefers ${ctx.bestSan ?? 'its top move'}.`,
  };
};

const DETECTORS: Detector[] = [
  detectMissedMate,
  detectMateThreat,
  detectHungPiece,
  detectMissedFreePiece,
  detectForkAllowed,
  detectMissedFork,
  detectSkewer,
  detectPin,
  detectKingSafety,
  detectOpeningPrinciple,
  detectMissedWinning,
  detectEndgame,
];

/** Explain one classified move from a finished analysis. */
export function explainMove(
  analysis: GameAnalysis,
  ply: number,
  context: ExplainContext = {},
): MoveExplanation | null {
  const judgement = analysis.moves[ply - 1];
  if (!judgement) return null;
  const fens = context.fens && context.fens.length > ply ? context.fens : fensFromSans(analysis.sans);
  const fenBefore = fens[ply - 1];
  const fenAfter = fens[ply];
  if (!fenBefore || !fenAfter) return null;
  const mover: Color = ply % 2 === 1 ? 'w' : 'b';
  const before = analysis.evals[ply - 1];
  const after = analysis.evals[ply];
  const whiteBefore = whiteWinProb(before);
  const whiteAfter = whiteWinProb(after);
  const ctx: Ctx = {
    analysis,
    judgement,
    fens,
    fenBefore,
    fenAfter,
    mover,
    opp: other(mover),
    played: playSan(fenBefore, judgement.san)?.move ?? null,
    bestUci: before.bestMove,
    bestSan: judgement.bestSan,
    pvBefore: before.pv,
    pvAfter: after.pv,
    oppReplySan: pvToSan(fenAfter, after.pv, 1)[0] ?? null,
    moverWinBefore: mover === 'w' ? whiteBefore : 100 - whiteBefore,
    moverWinAfter: mover === 'w' ? whiteAfter : 100 - whiteAfter,
    subj: judgement.mine ? 'You' : 'They',
    poss: judgement.mine ? 'your' : 'their',
    oppSubj: judgement.mine ? 'They' : 'You',
  };

  const hits: { theme: ThemeId; headline: string; explanation: string }[] = [];
  for (const detector of DETECTORS) {
    const hit = detector(ctx);
    if (hit && !hits.some((h) => h.theme === hit.theme)) hits.push(hit);
    if (hits.length >= 2) break;
  }

  const bestWhy = bestMoveWhy(ctx);
  let headline: string;
  let explanation: string;
  let primaryTheme: ThemeId;
  if (hits.length) {
    primaryTheme = hits[0].theme;
    headline = hits[0].headline;
    explanation = hits[0].explanation;
    if (hits[1] && hits[1].theme !== 'endgame-technique' && hits[1].theme !== 'missed-winning-tactic' && hits[1].theme !== 'king-safety' && hits[1].theme !== 'fork') {
      explanation += ` Also: ${hits[1].headline.charAt(0).toLowerCase()}${hits[1].headline.slice(1)}.`;
    }
  } else {
    primaryTheme = 'no-theme';
    headline = judgement.mine ? 'No single tactic explains this one' : 'No single tactic explains it';
    explanation =
      `The engine just likes ${ctx.bestSan ?? 'another move'} better${bestWhy ? ` — ${bestWhy}` : ''}. ` +
      `${judgement.san} moved the eval from ${evalForMover(ctx, 'before')} to ${evalForMover(ctx, 'after')} ` +
      `(−${Math.round(judgement.winLoss)}% win chance)${ctx.oppReplySan ? `, and ${ctx.poss === 'your' ? 'your opponent' : 'you'} can reply ${ctx.oppReplySan}` : ''}.`;
  }

  // Clock pressure: contributing factor only, from real clock data.
  let clockPressure: MoveExplanation['clockPressure'] = null;
  const secondsLeft = context.clocks?.[ply - 1];
  if (secondsLeft != null && (secondsLeft < 15 || (context.baseSeconds != null && secondsLeft < context.baseSeconds * 0.1))) {
    clockPressure = { secondsLeft: Math.round(secondsLeft), baseSeconds: context.baseSeconds ?? null };
    explanation += ` Clock pressure likely contributed: ${ctx.subj.toLowerCase()} had about ${Math.round(secondsLeft)}s left.`;
  }

  return {
    ply,
    mine: judgement.mine,
    themes: hits.length ? hits.map((h) => h.theme) : ['no-theme'],
    primaryTheme,
    headline,
    explanation,
    opponentReplySan: ctx.oppReplySan,
    bestSan: ctx.bestSan,
    bestWhy,
    clockPressure,
  };
}

/* ---------------- game coach summary ---------------- */

export interface CoachSummary {
  bullets: string[];
}

/** 2-3 grounded bullets: biggest theme, best moment, one focus tip. */
export function coachSummary(analysis: GameAnalysis, context: ExplainContext = {}): CoachSummary {
  const bullets: string[] = [];
  const myErrors = analysis.moves.filter((m) => m.mine && m.cls && !m.excluded);
  const explanations = new Map<number, MoveExplanation>();
  const explain = (ply: number) => {
    if (!explanations.has(ply)) {
      const e = explainMove(analysis, ply, context);
      if (e) explanations.set(ply, e);
    }
    return explanations.get(ply) ?? null;
  };

  if (myErrors.length) {
    const themeCounts = new Map<ThemeId, number>();
    for (const m of myErrors) {
      const e = explain(m.ply);
      if (e) themeCounts.set(e.primaryTheme, (themeCounts.get(e.primaryTheme) ?? 0) + 1);
    }
    const [topTheme, topCount] = [...themeCounts.entries()].sort((a, b) => b[1] - a[1])[0] ?? ['no-theme', 0];
    const worst = [...myErrors].sort((a, b) => b.winLoss - a.winLoss)[0];
    const worstExpl = explain(worst.ply);
    bullets.push(
      topCount > 1
        ? `Biggest theme: ${THEME_LABEL[topTheme].toLowerCase()} (${topCount}× this game). Worst moment: ${Math.ceil(worst.ply / 2)}${worst.ply % 2 ? '.' : '...'} ${worst.san} — ${worstExpl?.headline.toLowerCase() ?? 'see the move'}.`
        : `Biggest moment: ${Math.ceil(worst.ply / 2)}${worst.ply % 2 ? '.' : '...'} ${worst.san} — ${worstExpl?.headline.toLowerCase() ?? 'the turning point'} (−${Math.round(worst.winLoss)}% win chance).`,
    );
    bullets.push(`Focus next game: ${THEME_TRAINING[topTheme]}`);
  } else {
    bullets.push('Clean game: no inaccuracies, mistakes or blunders by engine standards. Keep doing that.');
  }

  // Best moment: opponent blunder/mistake that Arnav punished (or missed).
  const oppErrors = analysis.moves
    .filter((m) => !m.mine && (m.cls === 'blunder' || m.cls === 'mistake') && !m.excluded)
    .sort((a, b) => b.winLoss - a.winLoss);
  if (oppErrors.length) {
    const opp = oppErrors[0];
    const oppExpl = explain(opp.ply);
    const myReply = analysis.moves[opp.ply]; // next ply is Arnav's reply
    const moveLabel = `${Math.ceil(opp.ply / 2)}${opp.ply % 2 ? '.' : '...'} ${opp.san}`;
    if (myReply && myReply.mine && myReply.winLoss < 10) {
      bullets.splice(1, 0, `Best moment: they played ${moveLabel} (${oppExpl?.headline.toLowerCase() ?? 'an error'}) and you punished it with ${myReply.san}.`);
    } else if (myReply && myReply.mine) {
      bullets.splice(1, 0, `Missed chance: they played ${moveLabel} (${oppExpl?.headline.toLowerCase() ?? 'an error'}), but ${myReply.san} didn't punish it — ${myReply.bestSan ?? 'the engine move'} was the way.`);
    }
  }

  return { bullets: bullets.slice(0, 3) };
}

/* ---------------- theme weakness aggregation ---------------- */

export interface ThemeWeakness {
  games: number;
  /** Arnav mistakes+blunders with a primary theme. */
  errors: number;
  themes: { theme: ThemeId; count: number; pct: number }[];
  topTheme: ThemeId | null;
  /** Top theme per format, only where >= 3 errors exist. */
  byFormatTop: Record<string, { theme: ThemeId; count: number; errors: number }>;
  colorSplit: Record<'white' | 'black', { games: number; moves: number; blunders: number; mistakes: number; blunderRate: number }>;
  clockPressureErrors: number;
}

const explanationMemo = new Map<string, MoveExplanation | null>();

export function aggregateThemes(
  analyses: GameAnalysis[],
  clocksByGame: Map<string, { clocks: (number | null)[] | null; baseSeconds: number | null }> = new Map(),
): ThemeWeakness {
  const themeCounts = new Map<ThemeId, number>();
  const formatThemes = new Map<string, Map<ThemeId, number>>();
  const formatErrors = new Map<string, number>();
  const colorSplit: ThemeWeakness['colorSplit'] = {
    white: { games: 0, moves: 0, blunders: 0, mistakes: 0, blunderRate: 0 },
    black: { games: 0, moves: 0, blunders: 0, mistakes: 0, blunderRate: 0 },
  };
  let errors = 0;
  let clockPressureErrors = 0;

  for (const a of analyses) {
    colorSplit[a.color].games++;
    const fens = fensFromSans(a.sans);
    const clockCtx = clocksByGame.get(a.gameKey);
    for (const m of a.moves) {
      if (!m.mine || m.excluded) continue;
      colorSplit[a.color].moves++;
      if (m.cls === 'blunder') colorSplit[a.color].blunders++;
      if (m.cls === 'mistake') colorSplit[a.color].mistakes++;
      if (m.cls !== 'blunder' && m.cls !== 'mistake') continue;
      errors++;
      formatErrors.set(a.format, (formatErrors.get(a.format) ?? 0) + 1);
      const memoKey = `${a.gameKey}:${m.ply}:${a.analyzedAt}`;
      let expl = explanationMemo.get(memoKey);
      if (expl === undefined) {
        expl = explainMove(a, m.ply, { fens, clocks: clockCtx?.clocks ?? null, baseSeconds: clockCtx?.baseSeconds ?? null });
        explanationMemo.set(memoKey, expl);
      }
      const theme = expl?.primaryTheme ?? 'no-theme';
      themeCounts.set(theme, (themeCounts.get(theme) ?? 0) + 1);
      const ft = formatThemes.get(a.format) ?? new Map<ThemeId, number>();
      ft.set(theme, (ft.get(theme) ?? 0) + 1);
      formatThemes.set(a.format, ft);
      if (expl?.clockPressure) clockPressureErrors++;
    }
  }

  for (const c of ['white', 'black'] as const) {
    const d = colorSplit[c];
    d.blunderRate = d.moves ? Math.round((d.blunders / d.moves) * 1000) / 10 : 0;
  }
  const themes = [...themeCounts.entries()]
    .map(([theme, count]) => ({ theme, count, pct: errors ? Math.round((count / errors) * 100) : 0 }))
    .sort((a, b) => b.count - a.count);
  const byFormatTop: ThemeWeakness['byFormatTop'] = {};
  for (const [format, ft] of formatThemes) {
    const errs = formatErrors.get(format) ?? 0;
    if (errs < 3) continue;
    const [theme, count] = [...ft.entries()].sort((a, b) => b[1] - a[1])[0];
    byFormatTop[format] = { theme, count, errors: errs };
  }
  return {
    games: analyses.length,
    errors,
    themes,
    topTheme: themes[0]?.theme ?? null,
    byFormatTop,
    colorSplit,
    clockPressureErrors,
  };
}

export { evalLabel };
