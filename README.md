# ♞ Chess Coach

A personal chess coach that reviews my games to find my weaknesses — instead of
just showing Stockfish's best move like a normal analysis board.

It pulls games from **Chess.com** (`arnav17sharma`) and **Lichess**
(`Arnav17Sharma`) across **rapid, blitz and bullet** (tracked separately, with a
combined view), entirely in the browser. No backend, no account, no password:
both sites expose public APIs, and the app is a static site on GitHub Pages.

**Live:** https://arnav17sharma.github.io/chess-coach/

## Status: v0.1 — fetch + dashboard

- Ratings per platform/format (puzzle rating shown for context; the two sites'
  rating scales are not directly comparable)
- Recent games from both sites with opponent, result, opening, date and a link
  to the game
- Filter by format (All / Rapid / Blitz / Bullet) and platform
- Usernames are editable; data is cached in `localStorage` and refreshed on
  load or via the Refresh button
- Each source fails independently — if one API is down or rate-limits, the
  other still renders, with a retry button

## Roadmap

- **v0.2 — Engine analysis + weakness report.** Stockfish (WebAssembly) in a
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
- **Lichess:** `GET lichess.org/api/user/{user}` for ratings, then
  `GET lichess.org/api/games/user/{user}?perfType=...` (NDJSON) per format.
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

Vite + TypeScript, no runtime dependencies. Dark, mobile-friendly UI.
