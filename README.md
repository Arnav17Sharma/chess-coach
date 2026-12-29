# ♞ Chess Coach

A personal chess coach that reviews my games to find my weaknesses — instead of
just showing Stockfish's best move like a normal analysis board.

It pulls games from **Chess.com** (`arnav17sharma`) and **Lichess**
(`Arnav17Sharma`) across **rapid, blitz and bullet** (tracked separately, with a
combined view), entirely in the browser. No backend, no account, no password:
both sites expose public APIs, and the app is a static site on GitHub Pages.

**Live:** https://arnav17sharma.github.io/chess-coach/

## Status: v0.3 — Coach explanations + retry puzzles

- **Plain-English coach explanations for every classified move** (yours and
  your opponent's), in a coach panel under the board, in turning-point
  labels, and in move-list tooltips. Explanations are **grounded
  heuristics, not an LLM**: detectors over the board + engine PV verify
  each claim before it is phrased — hung pieces (static exchange
  evaluation), missed free pieces, forks and missed forks, pins, skewers,
  back-rank/mate threats, missed checkmates, king-safety checking
  sequences, opening-principle violations, endgame technique, and
  clock-pressure tags from real clock data (Chess.com `[%clk]` tags,
  Lichess clocks). When no theme is detected, the coach says so plainly
  and gives the eval swing + best move instead of inventing a reason.
- **Coach summary per game**: biggest theme/moment, best moment (opponent
  blunder you punished — or missed punishing), and one focus tip.
- **Theme weakness snapshot**: mistakes/blunders aggregated by theme with
  share %, top weakness + concrete training suggestion, per-format top
  theme, White vs Black blunder-rate split, and how many errors came
  under clock pressure. Honest small-sample states throughout.
- **Retry your mistakes**: your analyzed mistakes/blunders become puzzles
  (inaccuracies top up the set, labelled easier, when errors are scarce).
  Play the better move on the board — accepted if it is the engine's best
  or within 5% win chance of it (Stockfish-checked); wrong tries get
  feedback, hints reveal the theme then the piece to move, and revealing
  shows the solution + explanation + source game. Solved/attempts/streak
  persist on this device.

### v0.2b — Stockfish analysis + weakness snapshot

- **Analyze any game with Stockfish, entirely in your browser.** Click
  **Analyze game** in the viewer: the lite single-threaded Stockfish 17.1
  WASM build (~7 MB, downloaded lazily on first analysis, then cached by
  the browser) runs in a Web Worker and evaluates every position at
  depth 14 (soft-capped at 700 ms per position), with a progress bar and
  cancel. Results are cached per game in IndexedDB, so reopening an
  analyzed game is instant and only new games run the engine.
- **Live eval bar** next to the board (White win-chance proportion +
  numeric eval like `+1.2` / `M3`, flips with the board), **best-move
  arrow** on the board, and the engine's **top line in SAN** with the
  depth reached — all updating as you step through moves.
- **Move classification** by win-probability loss (inaccuracy ≥ 10,
  mistake ≥ 20, blunder ≥ 30 points; first 8 plies and already-decided
  positions excluded): marks in the move list (`?!` / `?` / `??`, yours
  colored, opponent's grey), per-move eval swing + best move on
  selection, game summary with Lichess-style accuracy estimate, counts,
  and clickable biggest turning points.
- **Eval graph** (in-page SVG): White win chance over the game, blunder /
  mistake dots, click to jump to any move.
- **Weakness snapshot** panel: aggregates all cached analyzed games —
  blunders/mistakes per game and accuracy by format (rapid/blitz/bullet
  tracked separately), and by phase (opening = first 8 moves; endgame =
  queens off or total non-pawn material ≤ 26; else middlegame), naming
  the phase where blunders cluster. Includes **Analyze recent 10
  rapid/blitz** batch mode (queue + progress + cancel; bullet excluded
  from the batch so clock scrambles don't skew the picture).
- If the engine fails to load, the viewer shows a clear error with retry
  and keeps working without analysis. No fake evals anywhere.
- **Click any game to replay it on a board inside this page** (Chessground +
  chess.js): orientation from your color, coordinates, last-move and check
  highlights, captured pieces + material difference, result banner, paired
  clickable move list, prev/next/first/last, keyboard arrows, autoplay, and
  board flip. The original game link is only a small secondary link in the
  viewer.
- Ratings per platform/format (puzzle rating shown for context; the two sites'
  rating scales are not directly comparable)
- Recent games from both sites; filter tabs show counts, and the list header
  always says "Showing X of Y games" so filter state is never ambiguous
- Usernames are editable; data is cached in `localStorage` and refreshed on
  load or via the Refresh button
- Each source fails independently and renders as soon as it lands; a failed
  or partial refresh never wipes previously cached data. Lichess is fetched
  in two requests total (profile + one combined export for all formats)
  with backoff retries on HTTP 429 — v0.1's four calls regularly rate-limited

## Roadmap

- **v0.4 — Training loop.** Spaced repetition for retry puzzles (resurface
  failed positions days later), opening repertoire leak detection (same
  opening, same early error), and deeper analysis (depth 18+) for
  turning points on demand.

## How it works

- **Chess.com:** `GET api.chess.com/pub/player/{user}/stats` for ratings and
  W/L/D, then walks `.../games/archives` newest-first (serially, as Chess.com
  asks) until it has enough recent games.
- **Lichess:** `GET lichess.org/api/user/{user}` for ratings, then one
  combined `GET lichess.org/api/games/user/{user}?perfType=bullet,blitz,rapid`
  NDJSON export, capped per format client-side.
- Results are normalized into one `Game`/`RatingInfo` model
  (`src/types.ts`) and cached locally with a timestamp.
- **Coach:** `src/coach/` — `themes.ts` holds the grounded detectors,
  explanation phrasing, coach summary and theme aggregation;
  `puzzles.ts` collects retry puzzles and judges answers;
  `puzzle-ui.ts` is the puzzle board. Detector unit tests live in
  `tests/coach.test.ts` (`npm test`).
- **Analysis:** `src/engine/` — `stockfish.ts` is a small UCI client for
  the Stockfish worker (lite single-threaded build, because GitHub Pages
  cannot set the COOP/COEP headers multithreaded builds need);
  `analysis.ts` holds the pure math (win probability, classification,
  accuracy, phases, aggregation); `store.ts` caches analyses in
  IndexedDB; `service.ts` runs jobs with progress/cancel. Scores are
  normalized to White's perspective; mate scores are handled explicitly.

## Local development

```bash
npm install
npm run dev      # http://localhost:5173/chess-coach/
npm run build    # type-check + production build into dist/
npm run preview  # preview the production build
```

## Deployment

Pushing to `main` triggers `.github/workflows/deploy.yml`, which builds the
app and deploys `dist/` to GitHub Pages (Settings → Pages → Source:
**GitHub Actions**). The Vite `base` is set to `/chess-coach/` to match the
Pages URL.

## Tech

Vite + TypeScript, Chessground (board) + chess.js (rules/PGN) + Stockfish
17.1 lite WASM (engine, lazy-loaded). Dark, mobile-friendly UI.

## License / credits

Engine analysis uses Stockfish.js 17.1 (lite), a WebAssembly port of the
Stockfish chess engine, under the **GNU GPL v3.0** — see
[`NOTICE.md`](NOTICE.md) and [`LICENSE.stockfish`](LICENSE.stockfish).
Chessground is GPL-3.0; chess.js is BSD-2-Clause.
