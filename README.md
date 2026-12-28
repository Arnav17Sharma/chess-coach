# ♞ Chess Coach

A personal chess coach that reviews my games to find my weaknesses — instead of
just showing Stockfish's best move like a normal analysis board.

It pulls games from **Chess.com** (`arnav17sharma`) and **Lichess**
(`Arnav17Sharma`) across **rapid, blitz and bullet** (tracked separately, with a
combined view), entirely in the browser. No backend, no account, no password:
both sites expose public APIs, and the app is a static site on GitHub Pages.

**Live:** https://arnav17sharma.github.io/chess-coach/

## Status: v0.2a — in-page board viewer

- **Click any game to replay it on a board inside this page** (Chessground +
  chess.js): orientation from your color, coordinates, last-move and check
  highlights, captured pieces + material difference, result banner, paired
  clickable move list, prev/next/first/last, keyboard arrows, autoplay, and
  board flip. The original game link is only a small secondary link in the
  viewer. An eval-bar placeholder marks where Stockfish analysis will sit —
  no fake numbers.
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

- **v0.2b — Engine analysis + weakness report.** Stockfish (WebAssembly) in a
  Web Worker analyzes fetched games: per-move evaluation, win-probability loss,
  blunder/mistake classification, and patterns aggregated by format, phase
  (opening/middlegame/endgame), color and theme (hanging pieces, missed forks,
  mate threats, time pressure). The data layer already stores each game's
  PGN/move list, and `src/engine/types.ts` defines the analyzer interface the
  worker will implement.
- **v0.3 — Coach layer.** Plain-English explanations of turning points
  (grounded in engine output, never free-form), board replay with arrows, and
  retry-your-blunder puzzles with graded hints and spaced repetition.

## How it works

- **Chess.com:** `GET api.chess.com/pub/player/{user}/stats` for ratings and
  W/L/D, then walks `.../games/archives` newest-first (serially, as Chess.com
  asks) until it has enough recent games.
- **Lichess:** `GET lichess.org/api/user/{user}` for ratings, then one
  combined `GET lichess.org/api/games/user/{user}?perfType=bullet,blitz,rapid`
  NDJSON export, capped per format client-side.
- Results are normalized into one `Game`/`RatingInfo` model
  (`src/types.ts`) and cached locally with a timestamp.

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

Vite + TypeScript, Chessground (board) + chess.js (rules/PGN). Dark, mobile-friendly UI.
