import { Chess } from 'chess.js';
import { Chessground } from 'chessground';
import type { Api } from 'chessground/api';
import type { Key } from 'chessground/types';
import type { DrawShape } from 'chessground/draw';
import 'chessground/assets/chessground.base.css';
import 'chessground/assets/chessground.brown.css';
import 'chessground/assets/chessground.cburnett.css';
import type { Game } from './types';
import { evalLabel, pvToSan, whiteWinProb } from './engine/analysis';
import {
  analyzeGame,
  cachedAnalysis,
  cancelAnalysis,
  gameKeyOf,
  jobState,
  onAnalysisChange,
  peekAnalysis,
} from './engine/service';
import { ANALYSIS_DEPTH, type GameAnalysis, type MoveClass } from './engine/types';
import { coachSummary, explainMove, type MoveExplanation } from './coach/themes';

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
const CLASS_SYMBOL: Record<MoveClass, string> = {
  inaccuracy: '?!',
  mistake: '?',
  blunder: '??',
};
const CLASS_LABEL: Record<MoveClass, string> = {
  inaccuracy: 'Inaccuracy',
  mistake: 'Mistake',
  blunder: 'Blunder',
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
 * board in place (no page re-render, no external navigation). Engine
 * analysis (Stockfish in a worker) is lazy: nothing downloads until the
 * user clicks "Analyze game" (or a cached analysis already exists).
 */
export function mountViewer(
  root: HTMLElement,
  game: Game,
  parsed: ParsedGame,
  opts: { myName: string; onClose: () => void; initialPly?: number; onPly?: (ply: number) => void },
): ViewerHandle {
  const total = parsed.plies.length - 1;
  const gameKey = gameKeyOf(game);
  let ply = Math.max(0, Math.min(total, opts.initialPly ?? total));
  let orientation: 'white' | 'black' = game.color;
  let timer: number | null = null;
  let destroyed = false;
  let analysis: GameAnalysis | null = cachedAnalysis(gameKey);
  let marksAppliedFor: GameAnalysis | null = null;
  const explainCache = new Map<string, MoveExplanation | null>();
  const explainContext = {
    fens: parsed.plies.map((p) => p.fen),
    clocks: game.clocks ?? null,
    baseSeconds: game.baseSeconds ?? null,
  };
  function explain(plyN: number): MoveExplanation | null {
    if (!analysis) return null;
    const key = `${analysis.analyzedAt}:${plyN}`;
    if (!explainCache.has(key)) explainCache.set(key, explainMove(analysis, plyN, explainContext));
    return explainCache.get(key) ?? null;
  }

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
      <div class="eval-wrap">
        <div class="eval-bar" data-eval-bar title="Stockfish evaluation (White's perspective)">
          <div class="eval-fill" data-eval-fill></div>
          <span class="eval-label" data-eval-label>Eval<br/>soon</span>
        </div>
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
    </div>
    <div class="analysis-panel" data-analysis></div>`;

  const boardEl = root.querySelector<HTMLElement>('.board')!;
  const cg: Api = Chessground(boardEl, {
    viewOnly: true,
    coordinates: true,
    orientation,
    fen: parsed.plies[ply].fen,
    highlight: { lastMove: true, check: true },
    animation: { enabled: true, duration: 200 },
    drawable: { enabled: true, visible: true },
  });

  const stripTop = root.querySelector<HTMLElement>('[data-strip="top"]')!;
  const stripBottom = root.querySelector<HTMLElement>('[data-strip="bottom"]')!;
  const plyLabel = root.querySelector<HTMLElement>('[data-ply-label]')!;
  const playBtn = root.querySelector<HTMLButtonElement>('[data-v="play"]')!;
  const movesEl = root.querySelector<HTMLElement>('.moves')!;
  const evalBar = root.querySelector<HTMLElement>('[data-eval-bar]')!;
  const evalFill = root.querySelector<HTMLElement>('[data-eval-fill]')!;
  const evalLabelEl = root.querySelector<HTMLElement>('[data-eval-label]')!;
  const panel = root.querySelector<HTMLElement>('[data-analysis]')!;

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

  function updateEvalBar(): void {
    if (!analysis) {
      evalBar.classList.remove('live');
      evalFill.style.height = '50%';
      evalFill.style.top = '';
      evalFill.style.bottom = '0';
      evalLabelEl.innerHTML = 'Eval<br/>soon';
      return;
    }
    const ev = analysis.evals[ply];
    const whitePct = whiteWinProb(ev);
    evalBar.classList.add('live');
    evalFill.style.height = `${whitePct}%`;
    if (orientation === 'white') {
      evalFill.style.bottom = '0';
      evalFill.style.top = '';
    } else {
      evalFill.style.top = '0';
      evalFill.style.bottom = '';
    }
    evalLabelEl.textContent = evalLabel(ev);
    // Label sits at White's end of the bar; keep it readable on that fill.
    evalBar.classList.toggle('flipped', orientation === 'black');
    evalLabelEl.classList.toggle('on-white', whitePct > 12);
    evalBar.title = `Stockfish depth ${ev.depth || analysis.depth}: ${evalLabel(ev)} (White's perspective), White win chance ≈ ${Math.round(whitePct)}%`;
  }

  function updateArrow(): void {
    const shapes: DrawShape[] = [];
    if (analysis) {
      const best = analysis.evals[ply].bestMove;
      if (best && best.length >= 4) {
        shapes.push({ orig: best.slice(0, 2) as Key, dest: best.slice(2, 4) as Key, brush: 'green' });
      }
    }
    cg.set({ drawable: { shapes } });
  }

  function applyMoveMarks(): void {
    if (!analysis || marksAppliedFor === analysis) return;
    marksAppliedFor = analysis;
    for (const m of analysis.moves) {
      if (!m.cls) continue;
      const btn = movesEl.querySelector<HTMLButtonElement>(`.mv[data-ply="${m.ply}"]`);
      if (!btn) continue;
      btn.classList.add(`cls-${m.cls}`, m.mine ? 'cls-mine' : 'cls-opp');
      btn.innerHTML = `${esc(m.san)}<span class="cls-sym">${CLASS_SYMBOL[m.cls]}</span>`;
      const expl = explain(m.ply);
      btn.title = `${CLASS_LABEL[m.cls]}${m.mine ? ' (you)' : ' (opponent)'} — ${expl ? `${expl.headline}. ` : ''}gave up ≈${Math.round(m.winLoss)}% win chance${m.bestSan ? `; best was ${m.bestSan}` : ''}`;
    }
  }

  function graphHtml(): string {
    if (!analysis) return '';
    const w = 100;
    const h = 36;
    const pts = analysis.evals.map((ev, i) => {
      const x = total === 0 ? 0 : (i / total) * w;
      const y = h - (whiteWinProb(ev) / 100) * h;
      return { x, y };
    });
    const line = pts.map((p) => `${p.x.toFixed(2)},${p.y.toFixed(2)}`).join(' ');
    const area = `0,${h} ${line} ${w},${h}`;
    const dots = analysis.moves
      .filter((m) => m.cls === 'blunder' || m.cls === 'mistake')
      .map((m) => {
        const p = pts[m.ply];
        return `<circle cx="${p.x.toFixed(2)}" cy="${p.y.toFixed(2)}" r="1.6" class="graph-dot ${m.mine ? 'mine' : 'opp'} ${m.cls}"><title>${m.ply % 2 ? Math.ceil(m.ply / 2) + '.' : Math.ceil(m.ply / 2) + '...'} ${esc(m.san)}${CLASS_SYMBOL[m.cls!]}${m.mine ? ' (you)' : ''}</title></circle>`;
      })
      .join('');
    const cur = pts[ply];
    return `
      <div class="graph-wrap">
        <svg class="eval-graph" data-graph viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" role="img"
             aria-label="Evaluation graph: White win chance over the game. Click to jump to a move.">
          <polygon points="${area}" class="graph-area"></polygon>
          <line x1="0" y1="${h / 2}" x2="${w}" y2="${h / 2}" class="graph-mid"></line>
          <polyline points="${line}" class="graph-line"></polyline>
          ${dots}
          <line x1="${cur.x}" y1="0" x2="${cur.x}" y2="${h}" class="graph-cur"></line>
          <circle cx="${cur.x}" cy="${cur.y}" r="1.8" class="graph-cur-dot"></circle>
        </svg>
        <div class="graph-scale muted small"><span>White winning ↑</span><span>click graph to jump</span><span>Black winning ↓</span></div>
      </div>`;
  }

  function moveDetailHtml(): string {
    if (!analysis) return '';
    const ev = analysis.evals[ply];
    const topLine = pvToSan(parsed.plies[ply].fen, ev.pv);
    const lineHtml = topLine.length
      ? `<div class="top-line"><span class="muted">Engine line (depth ${ev.depth || analysis.depth}):</span> ${esc(topLine.join(' '))}</div>`
      : '';
    if (ply === 0) {
      return `<div class="move-detail">Starting position · eval <strong>${evalLabel(ev)}</strong></div>${lineHtml}`;
    }
    const m = analysis.moves[ply - 1];
    const before = analysis.evals[ply - 1];
    const moveNo = `${Math.ceil(ply / 2)}${ply % 2 ? '.' : '...'}`;
    const clsHtml = m.cls
      ? `<span class="cls-badge cls-${m.cls} ${m.mine ? 'cls-mine' : 'cls-opp'}">${CLASS_LABEL[m.cls]}${CLASS_SYMBOL[m.cls]}</span>`
      : '';
    const bestHtml =
      m.bestSan && m.bestSan !== m.san
        ? ` Best was <strong>${esc(m.bestSan)}</strong>.`
        : m.bestSan
          ? ' That was the engine\'s top choice.'
          : '';
    const swing =
      m.winLoss >= 1
        ? ` Gave up ≈${Math.round(m.winLoss)}% win chance.`
        : ' Barely changed the evaluation.';
    return `<div class="move-detail">${moveNo} <strong>${esc(m.san)}</strong>${m.mine ? ' <span class="muted">(you)</span>' : ' <span class="muted">(opponent)</span>'} ${clsHtml}
      · eval ${evalLabel(before)} → <strong>${evalLabel(ev)}</strong>.${swing}${bestHtml}</div>${lineHtml}`;
  }

  function coachPanelHtml(): string {
    if (!analysis || ply === 0) return '';
    const m = analysis.moves[ply - 1];
    if (!m?.cls) return '';
    const expl = explain(ply);
    if (!expl) return '';
    const bestHtml = expl.bestSan
      ? `<p class="coach-best">Instead: <strong>${esc(expl.bestSan)}</strong>${expl.bestWhy ? ` — ${esc(expl.bestWhy)}` : ''}.</p>`
      : '';
    return `
      <div class="coach-panel">
        <div class="coach-head"><span class="coach-badge">Coach</span><strong>${esc(expl.headline)}</strong></div>
        <p>${esc(expl.explanation)}</p>
        ${bestHtml}
      </div>`;
  }

  function renderPanel(): void {
    const job = jobState(gameKey);
    if (!analysis && job && !job.error) {
      const pct = job.total ? Math.round((job.done / job.total) * 100) : 0;
      panel.innerHTML = `
        <div class="analysis-head"><strong>Analyzing with Stockfish…</strong>
          <button data-v="cancel-analysis">Cancel</button></div>
        <div class="progress"><div class="progress-fill" style="width:${pct}%"></div></div>
        <p class="muted small">Position ${job.done} of ${job.total} · depth ${ANALYSIS_DEPTH}. First run downloads the ~7 MB engine; after that it's cached by your browser.</p>`;
      return;
    }
    if (!analysis && job?.error) {
      panel.innerHTML = `
        <div class="banner error"><span><strong>Engine:</strong> ${esc(job.error)}</span>
          <button data-v="analyze">Retry analysis</button></div>
        <p class="muted small">The board viewer still works without analysis.</p>`;
      return;
    }
    if (!analysis) {
      panel.innerHTML = `
        <div class="analysis-head">
          <div><strong>Engine analysis</strong>
            <div class="muted small">Stockfish (in your browser) evaluates every position: live eval bar, best-move arrow, blunder/mistake marks, eval graph. First run downloads ~7 MB; results are cached on this device.</div>
          </div>
          <button class="primary" data-v="analyze">Analyze game</button>
        </div>`;
      return;
    }
    const a = analysis;
    const turning = a.turningPoints.length
      ? `<div class="turning"><span class="muted">Biggest turning points:</span> ${a.turningPoints
          .map((m) => {
            const expl = explain(m.ply);
            return `<button class="linklike" data-v="goto" data-ply="${m.ply}">${Math.ceil(m.ply / 2)}${m.ply % 2 ? '.' : '...'} ${esc(m.san)}${m.cls ? CLASS_SYMBOL[m.cls] : ''} (−${Math.round(m.winLoss)}%)${expl ? ` — ${esc(expl.headline.toLowerCase())}` : ''}</button>`;
          })
          .join(' · ')}</div>`
      : '<div class="turning muted">No big turning points — a clean game by engine standards.</div>';
    const summary = coachSummary(a, explainContext);
    const coachSummaryHtml = summary.bullets.length
      ? `<div class="coach-summary"><strong>Coach summary</strong><ul>${summary.bullets.map((b) => `<li>${esc(b)}</li>`).join('')}</ul></div>`
      : '';
    panel.innerHTML = `
      <div class="analysis-head">
        <strong>Stockfish analysis</strong>
        <span class="muted small">depth ${a.depth} · cached on this device</span>
      </div>
      <div class="summary-row">
        <span class="summary-stat"><strong>${a.accuracy != null ? `${Math.round(a.accuracy)}%` : '—'}</strong><span class="muted small">your accuracy</span></span>
        <span class="summary-stat"><strong class="cls-blunder-text">${a.counts.blunder}</strong><span class="muted small">blunders ??</span></span>
        <span class="summary-stat"><strong class="cls-mistake-text">${a.counts.mistake}</strong><span class="muted small">mistakes ?</span></span>
        <span class="summary-stat"><strong class="cls-inaccuracy-text">${a.counts.inaccuracy}</strong><span class="muted small">inaccuracies ?!</span></span>
      </div>
      ${coachSummaryHtml}
      ${turning}
      ${graphHtml()}
      ${coachPanelHtml()}
      ${moveDetailHtml()}`;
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
    applyMoveMarks();
    updateEvalBar();
    updateArrow();
    renderPanel();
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
    const graph = target.closest<SVGSVGElement>('[data-graph]');
    if (graph) {
      const rect = graph.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
      stopAutoplay();
      goTo(Math.round(ratio * total));
      return;
    }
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
      case 'analyze':
        void analyzeGame(game, parsed);
        break;
      case 'cancel-analysis':
        cancelAnalysis(gameKey);
        break;
      case 'goto':
        stopAutoplay();
        goTo(Number(btn.dataset.ply));
        break;
    }
  });

  const unsubscribe = onAnalysisChange(() => {
    if (destroyed) return;
    const fresh = cachedAnalysis(gameKey);
    if (fresh && fresh !== analysis) analysis = fresh;
    render();
  });
  if (!analysis) {
    void peekAnalysis(gameKey).then((stored) => {
      if (!destroyed && stored) {
        analysis = stored;
        render();
      }
    });
  }

  render();

  return {
    destroy() {
      destroyed = true;
      unsubscribe();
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
