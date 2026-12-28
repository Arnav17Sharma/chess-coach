import { Chess } from 'chess.js';
import { Chessground } from 'chessground';
import type { Api } from 'chessground/api';
import type { Key } from 'chessground/types';
import 'chessground/assets/chessground.base.css';
import 'chessground/assets/chessground.brown.css';
import 'chessground/assets/chessground.cburnett.css';
import type { Game } from './types';

export interface Ply {
  /** 0 = starting position, n = after move n. */
  index: number;
  san: string | null;
  fen: string;
  from: string | null;
  to: string | null;
  /** Side to move is in check in this position. */
  check: boolean;
  /** Pieces captured BY white / BY black up to this ply (piece letters). */
  capturedByWhite: string[];
  capturedByBlack: string[];
  /** Material balance in pawns, from White's perspective. */
  material: number;
}

export interface ParsedGame {
  plies: Ply[];
  sans: string[];
}

const VALUES: Record<string, number> = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
const GLYPHS: Record<string, string> = {
  k: '♚', q: '♛', r: '♜', b: '♝', n: '♞', p: '♟',
};

/**
 * Turn a stored game into a list of positions.
 * Chess.com games carry a full PGN; Lichess games carry a SAN move list.
 * Returns null if the moves cannot be parsed (viewer then shows a notice
 * instead of a broken board).
 */
export function parseGame(game: Game): ParsedGame | null {
  if (!game.pgn) return null;
  const chess = new Chess();
  try {
    if (game.platform === 'chesscom') {
      chess.loadPgn(game.pgn);
    } else {
      for (const san of game.pgn.split(/\s+/).filter(Boolean)) chess.move(san);
    }
  } catch {
    return null;
  }
  const history = chess.history({ verbose: true });
  if (!history.length) return null;

  const plies: Ply[] = [];
  const capturedByWhite: string[] = [];
  const capturedByBlack: string[] = [];
  const snapshot = (index: number, san: string | null, fen: string, from: string | null, to: string | null): Ply => {
    const probe = new Chess(fen);
    let material = 0;
    for (const row of probe.board()) {
      for (const sq of row) {
        if (sq) material += (sq.color === 'w' ? 1 : -1) * (VALUES[sq.type] ?? 0);
      }
    }
    return {
      index,
      san,
      fen,
      from,
      to,
      check: probe.inCheck(),
      capturedByWhite: [...capturedByWhite],
      capturedByBlack: [...capturedByBlack],
      material,
    };
  };

  plies.push(snapshot(0, null, history[0].before, null, null));
  history.forEach((m, i) => {
    if (m.captured) {
      (m.color === 'w' ? capturedByWhite : capturedByBlack).push(m.captured);
    }
    plies.push(snapshot(i + 1, m.san, m.after, m.from, m.to));
  });
  return { plies, sans: history.map((m) => m.san) };
}

function capturedHtml(pieces: string[], colorClass: string): string {
  const order = ['q', 'r', 'b', 'n', 'p'];
  const sorted = [...pieces].sort((a, b) => order.indexOf(a) - order.indexOf(b));
  return sorted.map((p) => `<span class="cap-piece ${colorClass}">${GLYPHS[p]}</span>`).join('');
}

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export interface ViewerHandle {
  destroy(): void;
  handleKey(e: KeyboardEvent): boolean;
}

/**
 * Mount the in-page board viewer into `root`. All navigation updates the
 * board in place (no page re-render, no external navigation).
 */
export function mountViewer(
  root: HTMLElement,
  game: Game,
  parsed: ParsedGame,
  opts: { myName: string; onClose: () => void; initialPly?: number; onPly?: (ply: number) => void },
): ViewerHandle {
  const total = parsed.plies.length - 1;
  let ply = Math.max(0, Math.min(total, opts.initialPly ?? total));
  let orientation: 'white' | 'black' = game.color;
  let timer: number | null = null;

  const whiteName = game.white ?? (game.color === 'white' ? opts.myName : game.opponent);
  const blackName = game.black ?? (game.color === 'black' ? opts.myName : game.opponent);
  const whiteRating = game.whiteRating ?? (game.color === 'white' ? game.myRating : game.opponentRating);
  const blackRating = game.blackRating ?? (game.color === 'black' ? game.myRating : game.opponentRating);
  const resultText =
    game.result === 'win' ? 'You won' : game.result === 'draw' ? 'Draw' : 'You lost';
  const score = game.score ? ` · ${game.score}` : '';

  const moveRows: string[] = [];
  for (let i = 0; i < parsed.sans.length; i += 2) {
    const num = i / 2 + 1;
    const white = `<button class="mv" data-ply="${i + 1}">${esc(parsed.sans[i])}</button>`;
    const black = parsed.sans[i + 1]
      ? `<button class="mv" data-ply="${i + 2}">${esc(parsed.sans[i + 1])}</button>`
      : '<span class="mv empty"></span>';
    moveRows.push(`<div class="mv-row"><span class="mv-num">${num}.</span>${white}${black}</div>`);
  }

  root.innerHTML = `
    <div class="viewer-head">
      <div>
        <div class="viewer-title">${esc(whiteName)}${whiteRating != null ? ` <span class="muted">(${whiteRating})</span>` : ''}
          <span class="muted">vs</span>
          ${esc(blackName)}${blackRating != null ? ` <span class="muted">(${blackRating})</span>` : ''}</div>
        <div class="muted small">${esc(game.opening ?? 'Unknown opening')} · ${game.format} · ${game.platform === 'chesscom' ? 'Chess.com' : 'Lichess'}${game.timeControl ? ` · ${esc(game.timeControl)}` : ''}</div>
      </div>
      <div class="viewer-head-side">
        <span class="result-banner ${game.result}">${resultText}${score}</span>
        <button data-v="close" title="Close viewer">✕ Close</button>
      </div>
    </div>
    <div class="viewer-body">
      <div class="eval-wrap" title="Engine evaluation arrives with Stockfish analysis">
        <div class="eval-bar"><div class="eval-fill"></div><span class="eval-label">Eval<br/>soon</span></div>
      </div>
      <div class="board-col">
        <div class="player-strip" data-strip="top"></div>
        <div class="board-wrap"><div class="board"></div></div>
        <div class="player-strip" data-strip="bottom"></div>
        <div class="viewer-controls">
          <button data-v="first" title="First move (Home)">⏮</button>
          <button data-v="prev" title="Previous move (←)">‹</button>
          <button data-v="play" title="Play / pause (Space)">▶</button>
          <button data-v="next" title="Next move (→)">›</button>
          <button data-v="last" title="Last move (End)">⏭</button>
          <button data-v="flip" title="Flip board">⇅ Flip</button>
          <span class="muted small" data-ply-label></span>
        </div>
      </div>
      <div class="moves-col">
        <div class="moves">${moveRows.join('')}</div>
        ${game.url ? `<a class="small muted ext-link" href="${esc(game.url)}" target="_blank" rel="noopener">Open original game ↗</a>` : ''}
      </div>
    </div>`;

  const boardEl = root.querySelector<HTMLElement>('.board')!;
  const cg: Api = Chessground(boardEl, {
    viewOnly: true,
    coordinates: true,
    orientation,
    fen: parsed.plies[ply].fen,
    highlight: { lastMove: true, check: true },
    animation: { enabled: true, duration: 200 },
  });

  const stripTop = root.querySelector<HTMLElement>('[data-strip="top"]')!;
  const stripBottom = root.querySelector<HTMLElement>('[data-strip="bottom"]')!;
  const plyLabel = root.querySelector<HTMLElement>('[data-ply-label]')!;
  const playBtn = root.querySelector<HTMLButtonElement>('[data-v="play"]')!;
  const movesEl = root.querySelector<HTMLElement>('.moves')!;

  function strip(color: 'white' | 'black', p: Ply): string {
    const name = color === 'white' ? whiteName : blackName;
    const rating = color === 'white' ? whiteRating : blackRating;
    const captured = color === 'white' ? p.capturedByWhite : p.capturedByBlack;
    const capturedClass = color === 'white' ? 'cap-black' : 'cap-white';
    const diff = color === 'white' ? p.material : -p.material;
    const diffHtml = diff > 0 ? `<span class="mat-diff">+${diff}</span>` : '';
    return `<span class="strip-name">${esc(name)}${rating != null ? ` <span class="muted">(${rating})</span>` : ''}</span>
      <span class="captured">${capturedHtml(captured, capturedClass)}${diffHtml}</span>`;
  }

  function render(): void {
    opts.onPly?.(ply);
    const p = parsed.plies[ply];
    const turn = ply % 2 === 0 ? 'white' : 'black';
    cg.set({
      fen: p.fen,
      orientation,
      lastMove: p.from && p.to ? [p.from as Key, p.to as Key] : undefined,
      check: p.check ? turn : false,
    });
    const topColor = orientation === 'white' ? 'black' : 'white';
    stripTop.innerHTML = strip(topColor, p);
    stripBottom.innerHTML = strip(orientation, p);
    plyLabel.textContent =
      ply === 0 ? `Start · 0/${total}` : `Move ${Math.ceil(ply / 2)}${ply % 2 === 0 ? '…' : '.'} ${p.san} · ${ply}/${total}`;
    movesEl.querySelectorAll('.mv.active').forEach((el) => el.classList.remove('active'));
    const active = movesEl.querySelector<HTMLElement>(`.mv[data-ply="${ply}"]`);
    if (active) {
      active.classList.add('active');
      active.scrollIntoView({ block: 'nearest' });
    }
    playBtn.textContent = timer != null ? '⏸' : '▶';
  }

  function stopAutoplay(): void {
    if (timer != null) {
      window.clearInterval(timer);
      timer = null;
    }
  }
  function goTo(n: number): void {
    ply = Math.max(0, Math.min(total, n));
    render();
  }
  function togglePlay(): void {
    if (timer != null) {
      stopAutoplay();
      render();
      return;
    }
    if (ply >= total) ply = 0;
    timer = window.setInterval(() => {
      if (ply >= total) {
        stopAutoplay();
        render();
        return;
      }
      goTo(ply + 1);
      if (ply >= total) stopAutoplay();
      render();
    }, 900);
    render();
  }

  root.addEventListener('click', (e) => {
    const target = e.target as HTMLElement;
    const mv = target.closest<HTMLButtonElement>('.mv[data-ply]');
    if (mv) {
      stopAutoplay();
      goTo(Number(mv.dataset.ply));
      return;
    }
    const btn = target.closest<HTMLButtonElement>('button[data-v]');
    if (!btn) return;
    switch (btn.dataset.v) {
      case 'close':
        stopAutoplay();
        opts.onClose();
        break;
      case 'first': stopAutoplay(); goTo(0); break;
      case 'prev': stopAutoplay(); goTo(ply - 1); break;
      case 'next': stopAutoplay(); goTo(ply + 1); break;
      case 'last': stopAutoplay(); goTo(total); break;
      case 'flip': orientation = orientation === 'white' ? 'black' : 'white'; render(); break;
      case 'play': togglePlay(); break;
    }
  });

  render();

  return {
    destroy() {
      stopAutoplay();
      cg.destroy();
    },
    handleKey(e: KeyboardEvent): boolean {
      if (e.key === 'ArrowLeft') { stopAutoplay(); goTo(ply - 1); return true; }
      if (e.key === 'ArrowRight') { stopAutoplay(); goTo(ply + 1); return true; }
      if (e.key === 'Home') { stopAutoplay(); goTo(0); return true; }
      if (e.key === 'End') { stopAutoplay(); goTo(total); return true; }
      if (e.key === ' ') { togglePlay(); return true; }
      return false;
    },
  };
}
