import { Chess } from 'chess.js';
import { Chessground } from 'chessground';
import type { Api } from 'chessground/api';
import type { Key } from 'chessground/types';
import type { DrawShape } from 'chessground/draw';
import { pvToSan } from '../engine/analysis';
import { evaluateFen } from '../engine/stockfish';
import {
  ACCEPT_WIN_LOSS,
  judgePuzzleMove,
  loadPuzzleProgress,
  recordAttempt,
  savePuzzleProgress,
  type Puzzle,
  type PuzzleProgress,
} from './puzzles';
import { THEME_LABEL } from './themes';

/**
 * Retry-puzzle mode: positions from Arnav's own analyzed mistakes.
 * Session state lives at module level so a page re-render (data refresh)
 * remounts the board without losing the current puzzle.
 */

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

type Status = 'idle' | 'thinking' | 'checking' | 'wrong' | 'solved' | 'revealed';

interface Session {
  started: boolean;
  currentId: string | null;
  status: Status;
  message: string;
  hintLevel: number;
  fen: string | null;
}

const session: Session = {
  started: false,
  currentId: null,
  status: 'idle',
  message: '',
  hintLevel: 0,
  fen: null,
};

let progress: PuzzleProgress = loadPuzzleProgress();

export function puzzleProgress(): PuzzleProgress {
  return progress;
}

export interface PuzzleHandle {
  destroy(): void;
}

export function mountPuzzles(root: HTMLElement, puzzles: Puzzle[]): PuzzleHandle {
  let cg: Api | null = null;
  let destroyed = false;

  const current = (): Puzzle | null =>
    puzzles.find((p) => p.id === session.currentId) ?? puzzles[0] ?? null;

  function ensureCurrent(): Puzzle | null {
    let p = current();
    if (p && session.currentId !== p.id) {
      session.currentId = p.id;
      session.fen = p.fen;
      session.status = progress.results[p.id]?.solved ? 'solved' : 'thinking';
      session.hintLevel = 0;
      session.message = '';
    }
    return p;
  }

  function legalDests(fen: string): Map<Key, Key[]> {
    const chess = new Chess(fen);
    const dests = new Map<Key, Key[]>();
    for (const m of chess.moves({ verbose: true })) {
      const list = dests.get(m.from as Key) ?? [];
      list.push(m.to as Key);
      dests.set(m.from as Key, list);
    }
    return dests;
  }

  function statsHtml(): string {
    const solved = puzzles.filter((p) => progress.results[p.id]?.solved).length;
    const attempts = Object.values(progress.results).reduce((n, r) => n + r.attempts, 0);
    return `<span class="muted small">Solved ${solved}/${puzzles.length} · ${attempts} attempts · streak ${progress.streak} (best ${progress.bestStreak})</span>`;
  }

  function render(): void {
    if (destroyed) return;
    cg?.destroy();
    cg = null;
    if (!puzzles.length) {
      root.innerHTML = `
        <h2>Retry your mistakes</h2>
        <p class="muted">No puzzles yet — they are built from your own analyzed mistakes and blunders.
        Open a game and hit <strong>Analyze game</strong>, or use <strong>Analyze recent 10 rapid/blitz</strong> above,
        and your errors become puzzles here.</p>`;
      return;
    }
    const p = ensureCurrent()!;
    const solvedCount = puzzles.filter((x) => progress.results[x.id]?.solved).length;
    const allSolved = solvedCount === puzzles.length;
    if (!session.started) {
      root.innerHTML = `
        <h2>Retry your mistakes</h2>
        <p class="muted">${puzzles.length} position${puzzles.length === 1 ? '' : 's'} from your analyzed games where a better move existed.
        Find it this time. A move counts if it is the engine's best, or within ${ACCEPT_WIN_LOSS}% win chance of it.</p>
        <div class="batch-row"><button class="primary" data-p="start">${solvedCount ? 'Continue puzzles' : 'Start puzzles'}</button>${statsHtml()}</div>`;
      return;
    }

    const done = session.status === 'solved' || session.status === 'revealed';
    const moveLabel = `${Math.ceil(p.ply / 2)}${p.ply % 2 ? '.' : '...'}`;
    const solutionLine = pvToSan(p.fen, p.pv, 6).join(' ');
    const hintHtml =
      session.hintLevel >= 1 && !done
        ? `<p class="puzzle-hint">Hint — theme: <strong>${esc(THEME_LABEL[p.theme])}</strong>.${session.hintLevel >= 2 ? ' The circled piece is the one to move.' : ''}</p>`
        : '';
    const doneHtml = done
      ? `<div class="puzzle-done">
           <p><strong>${session.status === 'solved' ? 'Solved.' : 'Solution:'} ${esc(p.bestSan ?? p.bestUci)}</strong>
           ${solutionLine ? `<span class="muted">Engine line: ${esc(solutionLine)}</span>` : ''}</p>
           ${p.explanation ? `<p>${esc(p.explanation.explanation)}</p>` : ''}
           <p class="muted small">From your ${p.format} game vs ${esc(p.opponent)} (${p.platform === 'chesscom' ? 'Chess.com' : 'Lichess'}, ${new Date(p.date).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}), move ${moveLabel} — you played ${esc(p.playedSan)}.</p>
         </div>`
      : '';

    root.innerHTML = `
      <h2>Retry your mistakes</h2>
      <div class="puzzle-head">
        <div>
          <strong>${p.color === 'white' ? 'White' : 'Black'} to move</strong>
          <span class="muted">· you played ${esc(p.playedSan)} here and it cost ≈${Math.round(p.winLoss)}% win chance — find the better move</span>
          ${p.fromInaccuracy ? '<span class="tag">easier · inaccuracy</span>' : `<span class="tag">${p.cls}</span>`}
        </div>
        ${statsHtml()}
      </div>
      <div class="puzzle-body">
        <div class="board-col puzzle-board-col"><div class="board-wrap"><div class="board" data-puzzle-board></div></div></div>
        <div class="puzzle-side">
          ${session.message ? `<p class="puzzle-msg ${session.status}">${esc(session.message)}</p>` : ''}
          ${hintHtml}
          ${doneHtml}
          <div class="puzzle-controls">
            ${done ? '' : `<button data-p="hint" ${session.hintLevel >= 2 ? 'disabled' : ''}>Hint</button>
            <button data-p="reveal">Reveal solution</button>`}
            <button data-p="next" class="${done ? 'primary' : ''}">${allSolved && done ? 'Restart unsolved' : 'Next puzzle'}</button>
            <button data-p="skip" ${done ? 'hidden' : ''}>Skip</button>
          </div>
          <p class="muted small">Drag or tap-tap a piece. Promotion is auto-queen. Correct = engine best move, or within ${ACCEPT_WIN_LOSS}% win chance of it (checked by Stockfish).</p>
        </div>
      </div>`;

    const boardEl = root.querySelector<HTMLElement>('[data-puzzle-board]')!;
    const fen = session.fen ?? p.fen;
    const shapes: DrawShape[] = [];
    if (done) {
      shapes.push({ orig: p.bestUci.slice(0, 2) as Key, dest: p.bestUci.slice(2, 4) as Key, brush: 'green' });
    } else if (session.hintLevel >= 2) {
      shapes.push({ orig: p.bestUci.slice(0, 2) as Key, brush: 'yellow' });
    }
    cg = Chessground(boardEl, {
      fen,
      orientation: p.color,
      turnColor: p.color,
      coordinates: true,
      highlight: { lastMove: true, check: true },
      animation: { enabled: true, duration: 200 },
      movable: {
        free: false,
        color: done || session.status === 'checking' ? undefined : p.color,
        dests: legalDests(p.fen),
        showDests: true,
        events: { after: (orig, dest) => void onMove(orig, dest) },
      },
      drawable: { enabled: true, visible: true, shapes },
    });
  }

  async function onMove(orig: Key, dest: Key): Promise<void> {
    const p = current();
    if (!p || session.status === 'checking') return;
    const chess = new Chess(p.fen);
    const piece = chess.get(orig as never);
    const promotion = piece?.type === 'p' && (dest[1] === '8' || dest[1] === '1') ? 'q' : undefined;
    let move;
    try {
      move = chess.move({ from: orig, to: dest, promotion });
    } catch {
      render();
      return;
    }
    const submittedUci = `${orig}${dest}${promotion ?? ''}`;
    const fenAfter = chess.fen();
    session.fen = fenAfter;

    if (submittedUci === p.bestUci || chess.isCheckmate()) {
      const verdict = judgePuzzleMove(p, submittedUci, null, chess.isCheckmate());
      if (verdict.accepted) return solve(p, verdict.exact);
    }
    session.status = 'checking';
    session.message = 'Checking with Stockfish…';
    render();
    try {
      const evalAfter = await evaluateFen(fenAfter, 12);
      if (destroyed) return;
      const verdict = judgePuzzleMove(p, submittedUci, evalAfter, false);
      if (verdict.accepted) {
        solve(p, false);
      } else {
        progress = recordAttempt(progress, p.id, 'wrong');
        savePuzzleProgress(progress);
        session.status = 'wrong';
        session.fen = p.fen;
        session.message =
          verdict.winLoss != null && verdict.winLoss < p.winLoss
            ? `${move.san} is better than ${p.playedSan}, but still gives up ≈${Math.round(verdict.winLoss)}% — there is a stronger move. Try again.`
            : `${move.san} doesn't fix it (gives up ≈${Math.round(verdict.winLoss ?? p.winLoss)}%). Look for checks, captures and threats. Try again.`;
        render();
      }
    } catch {
      if (destroyed) return;
      session.status = 'wrong';
      session.fen = p.fen;
      session.message = 'Engine check failed — only the exact best move can be verified right now. Try again or reveal.';
      render();
    }
  }

  function solve(p: Puzzle, exact: boolean): void {
    progress = recordAttempt(progress, p.id, 'solved');
    savePuzzleProgress(progress);
    session.status = 'solved';
    session.fen = p.fen;
    session.message = exact ? 'Exactly the engine move. ' : 'That works — within tolerance of the best move. ';
    render();
  }

  function nextPuzzle(): void {
    const unsolved = puzzles.filter((x) => !progress.results[x.id]?.solved && x.id !== session.currentId);
    const pool = unsolved.length ? unsolved : puzzles.filter((x) => x.id !== session.currentId);
    const next = pool[0] ?? puzzles[0];
    session.currentId = next.id;
    session.fen = next.fen;
    session.status = progress.results[next.id]?.solved ? 'solved' : 'thinking';
    session.hintLevel = 0;
    session.message = '';
    render();
  }

  root.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-p]');
    if (!btn) return;
    const p = current();
    switch (btn.dataset.p) {
      case 'start':
        session.started = true;
        render();
        break;
      case 'hint':
        session.hintLevel = Math.min(2, session.hintLevel + 1);
        render();
        break;
      case 'reveal':
        if (p) {
          progress = recordAttempt(progress, p.id, 'revealed');
          savePuzzleProgress(progress);
          session.status = 'revealed';
          session.fen = p.fen;
          session.message = '';
          render();
        }
        break;
      case 'next':
      case 'skip':
        nextPuzzle();
        break;
    }
  });

  render();
  return {
    destroy() {
      destroyed = true;
      cg?.destroy();
      cg = null;
    },
  };
}
