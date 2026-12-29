import assert from 'node:assert';
import { explainMove, seeCapture, aggregateThemes, coachSummary } from '../src/coach/themes';
import { collectPuzzles, judgePuzzleMove, recordAttempt, type PuzzleProgress } from '../src/coach/puzzles';
import type { GameAnalysis, MoveJudgement, PositionEval } from '../src/engine/types';

let passed = 0;
function check(name: string, fn: () => void): void {
  fn();
  passed++;
  console.log(`ok - ${name}`);
}

const ev = (partial: Partial<PositionEval>): PositionEval => ({
  cp: 0, mate: null, bestMove: null, pv: [], depth: 14, ...partial,
});

function makeAnalysis(opts: {
  sans: string[];
  color?: 'white' | 'black';
  evals: PositionEval[];
  judgement: Partial<MoveJudgement>;
}): GameAnalysis {
  const ply = opts.judgement.ply ?? 1;
  const move: MoveJudgement = {
    ply,
    san: opts.sans[ply - 1],
    mine: true,
    phase: 'middlegame',
    winLoss: 35,
    cls: 'blunder',
    excluded: false,
    bestSan: null,
    ...opts.judgement,
  };
  return {
    gameKey: 'chesscom:test',
    platform: 'chesscom',
    format: 'rapid',
    color: opts.color ?? 'white',
    opponent: 'Tester',
    date: '2026-12-28T00:00:00Z',
    depth: 14,
    analyzedAt: '2026-12-28T00:00:00Z',
    evals: opts.evals,
    sans: opts.sans,
    moves: opts.sans.map((san, i) =>
      i === ply - 1
        ? move
        : { ply: i + 1, san, mine: (i % 2 === 0) === ((opts.color ?? 'white') === 'white'), phase: 'middlegame' as const, winLoss: 0, cls: null, excluded: false, bestSan: null },
    ),
    accuracy: 50,
    counts: { inaccuracy: 0, mistake: 0, blunder: 1 },
    turningPoints: [move],
  };
}

check('SEE: undefended queen attacked by knight is winning capture', () => {
  assert.equal(seeCapture('4k3/8/2n5/4Q3/8/8/8/4K3 b - - 0 1', 'e5', 'b'), 9);
});

check('SEE: defended knight attacked by pawn still loses exchange', () => {
  // Nf3 defended by pawn g2, attacked by pawn e4: exf3 gxf3 nets +2.
  assert.equal(seeCapture('4k3/8/8/8/4p3/5N2/6P1/4K3 b - - 0 1', 'f3', 'b'), 2);
});

check('SEE: defended knight attacked by knight is even', () => {
  assert.equal(seeCapture('4k3/8/8/8/8/5N2/6P1/4K1n1 b - - 0 1', 'f3', 'b'), 0);
});

check('hung piece: Qxe5+ into Nxe5', () => {
  const analysis = makeAnalysis({
    sans: ['Qxe5+'],
    evals: [
      ev({ cp: 0, bestMove: 'h5d1', pv: ['h5d1'] }),
      ev({ cp: -800, bestMove: 'c6e5', pv: ['c6e5'] }),
    ],
    judgement: { bestSan: 'Qd1' },
  });
  const expl = explainMove(analysis, 1, {
    fens: ['4k3/8/2n5/4p2Q/8/8/8/4K3 w - - 0 1', '4k3/8/2n5/4Q3/8/8/8/4K3 b - - 0 1'],
  });
  assert.equal(expl?.primaryTheme, 'hung-piece');
  assert.match(expl!.headline, /hung your queen on e5/);
  assert.match(expl!.explanation, /Nxe5/);
  console.log('   ', expl!.headline, '—', expl!.explanation);
});

check('missed free piece: fxe5 available, played Kh1', () => {
  const analysis = makeAnalysis({
    sans: ['Kh1'],
    evals: [
      ev({ cp: 300, bestMove: 'f4e5', pv: ['f4e5'] }),
      ev({ cp: 0, bestMove: 'e5f3', pv: ['e5f3'] }),
    ],
    judgement: { bestSan: 'fxe5' },
  });
  const expl = explainMove(analysis, 1, {
    fens: ['4k3/8/8/4n3/5P2/8/8/6K1 w - - 0 1', '4k3/8/8/4n3/5P2/8/8/7K b - - 0 1'],
  });
  assert.equal(expl?.primaryTheme, 'missed-free-piece');
  assert.match(expl!.headline, /free knight on e5/);
  console.log('   ', expl!.headline, '—', expl!.explanation);
});

check('fork allowed: Ne2+ forks king and rook', () => {
  const analysis = makeAnalysis({
    sans: ['h3'],
    evals: [
      ev({ cp: 0, bestMove: 'c1c2', pv: ['c1c2'] }),
      ev({ cp: -500, bestMove: 'd4e2', pv: ['d4e2'] }),
    ],
    judgement: { bestSan: 'Rc2' },
  });
  const expl = explainMove(analysis, 1, {
    fens: ['4k3/8/8/8/3n4/8/7P/2R3K1 w - - 0 1', '4k3/8/8/8/3n4/7P/8/2R3K1 b - - 0 1'],
  });
  assert.equal(expl?.primaryTheme, 'fork');
  assert.match(expl!.explanation, /king on g1/);
  assert.match(expl!.explanation, /rook on c1/);
  console.log('   ', expl!.headline, '—', expl!.explanation);
});

check('back-rank mate allowed', () => {
  const analysis = makeAnalysis({
    sans: ['b3'],
    evals: [
      ev({ cp: 0, bestMove: 'g2g3', pv: ['g2g3'] }),
      ev({ cp: null, mate: -1, bestMove: 'a8a1', pv: ['a8a1'] }),
    ],
    judgement: { bestSan: 'g3' },
  });
  const expl = explainMove(analysis, 1, {
    fens: ['r5k1/8/8/8/8/8/1P3PPP/6K1 w - - 0 1', 'r5k1/8/8/8/8/1P6/5PPP/6K1 b - - 0 1'],
  });
  assert.equal(expl?.primaryTheme, 'back-rank');
  console.log('   ', expl!.headline, '—', expl!.explanation);
});

check('missed mate in 1 (scholar position)', () => {
  const analysis = makeAnalysis({
    sans: ['Qxe5+'],
    evals: [
      ev({ cp: null, mate: 1, bestMove: 'h5f7', pv: ['h5f7'] }),
      ev({ cp: 200, bestMove: 'c6e5', pv: ['c6e5'] }),
    ],
    judgement: { bestSan: 'Qxf7#' },
  });
  const expl = explainMove(analysis, 1, {
    fens: [
      'r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 0 1',
      'r1bqkb1r/pppp1ppp/2n2n2/4Q3/2B1P3/8/PPPP1PPP/RNB1K1NR b KQkq - 0 1',
    ],
  });
  assert.equal(expl?.primaryTheme, 'missed-mate');
  assert.match(expl!.headline, /missed checkmate in 1/);
  console.log('   ', expl!.headline, '—', expl!.explanation);
});

check('pin detected as secondary theme (Nc3 into Bb4 pin)', () => {
  const analysis = makeAnalysis({
    sans: ['Nc3'],
    evals: [
      ev({ cp: 0, bestMove: 'b1a3', pv: ['b1a3'] }),
      ev({ cp: -300, bestMove: 'b4c3', pv: ['b4c3'] }),
    ],
    judgement: { bestSan: 'Na3' },
  });
  const expl = explainMove(analysis, 1, {
    fens: ['4k3/8/8/8/1b6/8/8/1N2K3 w - - 0 1', '4k3/8/8/8/1b6/2N5/8/4K3 b - - 0 1'],
  });
  assert.ok(expl?.themes.includes('pin'), `themes: ${expl?.themes}`);
  console.log('   ', expl!.headline, '| themes:', expl!.themes.join(','));
});

check('clock pressure tag from real clock data', () => {
  const analysis = makeAnalysis({
    sans: ['Qxe5+'],
    evals: [
      ev({ cp: 0, bestMove: 'h5d1', pv: ['h5d1'] }),
      ev({ cp: -800, bestMove: 'c6e5', pv: ['c6e5'] }),
    ],
    judgement: { bestSan: 'Qd1' },
  });
  const expl = explainMove(analysis, 1, {
    fens: ['4k3/8/2n5/4p2Q/8/8/8/4K3 w - - 0 1', '4k3/8/2n5/4Q3/8/8/8/4K3 b - - 0 1'],
    clocks: [8],
    baseSeconds: 600,
  });
  assert.equal(expl?.clockPressure?.secondsLeft, 8);
  assert.match(expl!.explanation, /Clock pressure/);
});

check('honest no-theme fallback', () => {
  const analysis = makeAnalysis({
    sans: ['Nf3'],
    evals: [
      ev({ cp: 30, bestMove: 'd2d4', pv: ['d2d4', 'd7d5'] }),
      ev({ cp: -120, bestMove: 'd7d5', pv: ['d7d5'] }),
    ],
    judgement: { bestSan: 'd4', cls: 'inaccuracy', winLoss: 12 },
  });
  const expl = explainMove(analysis, 1, {
    fens: [
      'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
      'rnbqkbnr/pppppppp/8/8/8/5N2/PPPPPPPP/RNBQKB1R b KQkq - 1 1',
    ],
  });
  assert.equal(expl?.primaryTheme, 'no-theme');
  assert.match(expl!.explanation, /engine just likes d4/);
  console.log('   ', expl!.headline, '—', expl!.explanation);
});

check('puzzle collection + judging tolerance', () => {
  const analysis = makeAnalysis({
    sans: ['Qxe5+', 'Nxe5'],
    evals: [
      ev({ cp: 0, bestMove: 'h5d1', pv: ['h5d1', 'd7d5'] }),
      ev({ cp: -800, bestMove: 'c6e5', pv: ['c6e5'] }),
      ev({ cp: -800 }),
    ],
    judgement: { bestSan: 'Qd1' },
  });
  // collectPuzzles reconstructs FENs from SANs; use a legal short game instead.
  const legal = makeAnalysis({
    sans: ['e4', 'e5', 'Qh5', 'Nc6', 'Qxe5+', 'Nxe5'],
    evals: [ev({}), ev({}), ev({}), ev({}), ev({ cp: 0, bestMove: 'h5d1', pv: ['h5d1'] }), ev({ cp: -800 }), ev({ cp: -800 })],
    judgement: { ply: 5, bestSan: 'Qd1' },
  });
  void analysis;
  const progress: PuzzleProgress = { results: {}, streak: 0, bestStreak: 0 };
  const puzzles = collectPuzzles([legal], progress);
  assert.equal(puzzles.length, 1);
  const p = puzzles[0];
  assert.equal(p.playedSan, 'Qxe5+');
  assert.equal(judgePuzzleMove(p, 'h5d1', null, false).accepted, true);
  // A move losing ~3 win-% points is within the 5-point tolerance.
  assert.equal(judgePuzzleMove(p, 'h5e2', ev({ cp: -20 }), false).accepted, true);
  // The original blunder (eval -8) is rejected.
  assert.equal(judgePuzzleMove(p, 'h5e5', ev({ cp: -800 }), false).accepted, false);
  const afterSolve = recordAttempt(progress, p.id, 'solved');
  assert.equal(afterSolve.streak, 1);
  assert.equal(afterSolve.results[p.id].solved, true);
});

check('theme aggregation counts primary themes + color split', () => {
  const legal = makeAnalysis({
    sans: ['e4', 'e5', 'Qh5', 'Nc6', 'Qxe5+', 'Nxe5'],
    evals: [ev({}), ev({}), ev({}), ev({}), ev({ cp: 0, bestMove: 'h5d1', pv: ['h5d1'] }), ev({ cp: -800, bestMove: 'c6e5', pv: ['c6e5'] }), ev({ cp: -800 })],
    judgement: { ply: 5, bestSan: 'Qd1' },
  });
  const agg = aggregateThemes([legal]);
  assert.equal(agg.errors, 1);
  assert.equal(agg.topTheme, 'hung-piece');
  assert.equal(agg.colorSplit.white.blunders, 1);
});

check('coach summary: punished opponent blunder', () => {
  // 1.e4 e5 2.Qh5 Nc6 3.Qxe5+ Nxe5 — here Arnav is Black, White blunders.
  const a = makeAnalysis({
    sans: ['e4', 'e5', 'Qh5', 'Nc6', 'Qxe5+', 'Nxe5'],
    color: 'black',
    evals: [ev({}), ev({}), ev({}), ev({}), ev({ cp: 0, bestMove: 'h5d1', pv: ['h5d1'] }), ev({ cp: -800, bestMove: 'c6e5', pv: ['c6e5'] }), ev({ cp: -800 })],
    judgement: { ply: 5, bestSan: 'Qd1', mine: false },
  });
  const summary = coachSummary(a);
  console.log('   ', summary.bullets.join(' | '));
  assert.ok(summary.bullets.some((b) => b.includes('punished it with Nxe5')));
});

console.log(`\n${passed} tests passed`);
