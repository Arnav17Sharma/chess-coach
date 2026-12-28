import './style.css';
import { fetchChessCom } from './api/chesscom';
import { fetchLichess } from './api/lichess';
import { loadCache, saveCache } from './cache';
import { mountViewer, parseGame, type ParsedGame, type ViewerHandle } from './viewer';
import { FORMATS, type Format, type Game, type Platform, type RatingInfo, type SourceData } from './types';

type FormatFilter = 'all' | Format;
type PlatformFilter = 'all' | Platform;

interface State {
  chesscomUsername: string;
  lichessUsername: string;
  chesscom: SourceData | null;
  lichess: SourceData | null;
  errors: Partial<Record<Platform, string>>;
  loading: boolean;
  fromCacheAt: string | null;
  formatFilter: FormatFilter;
  platformFilter: PlatformFilter;
  selectedId: string | null;
  viewerPly: number | null;
}

const state: State = {
  chesscomUsername: 'arnav17sharma',
  lichessUsername: 'Arnav17Sharma',
  chesscom: null,
  lichess: null,
  errors: {},
  loading: false,
  fromCacheAt: null,
  formatFilter: 'all',
  platformFilter: 'all',
  selectedId: null,
  viewerPly: null,
};

let viewer: ViewerHandle | null = null;
let viewerGameId: string | null = null;
const parsedCache = new Map<string, ParsedGame | null>();

const app = document.getElementById('app')!;

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

const PLATFORM_LABEL: Record<Platform, string> = { chesscom: 'Chess.com', lichess: 'Lichess' };
const cap = (s: string) => s[0].toUpperCase() + s.slice(1);

function fmtDate(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

function allGames(): Game[] {
  return [...(state.chesscom?.games ?? []), ...(state.lichess?.games ?? [])].sort((a, b) =>
    b.date.localeCompare(a.date),
  );
}

function filteredGames(): Game[] {
  return allGames()
    .filter((g) => state.formatFilter === 'all' || g.format === state.formatFilter)
    .filter((g) => state.platformFilter === 'all' || g.platform === state.platformFilter);
}

function selectedGame(): Game | null {
  if (!state.selectedId) return null;
  return allGames().find((g) => `${g.platform}:${g.id}` === state.selectedId) ?? null;
}

function ratingCard(r: RatingInfo): string {
  const wld =
    r.wins != null ? `<div class="muted">${r.wins}W · ${r.draws ?? 0}D · ${r.losses ?? 0}L</div>` : '';
  const games = r.games != null ? `<div class="muted">${r.games} games</div>` : '';
  return `
    <div class="card">
      <div class="card-head"><span>${PLATFORM_LABEL[r.platform]}</span><span class="tag">${cap(r.format)}</span></div>
      <div class="rating">${r.rating ?? '—'}${r.provisional ? '<span class="prov" title="Provisional rating">?</span>' : ''}</div>
      ${games}${wld}
    </div>`;
}

function gameRow(g: Game): string {
  const badge = g.result === 'win' ? 'W' : g.result === 'draw' ? 'D' : 'L';
  const opp = `${esc(g.opponent)}${g.opponentRating != null ? ` <span class="muted">(${g.opponentRating})</span>` : ''}`;
  const meta = [g.opening, g.timeControl ? `${g.timeControl}` : null].filter(Boolean).join(' · ');
  const key = `${g.platform}:${g.id}`;
  const selected = state.selectedId === key;
  return `
    <li class="game ${selected ? 'selected' : ''}" data-game="${esc(key)}" role="button" tabindex="0"
        title="Open in board viewer" aria-label="View game vs ${esc(g.opponent)}">
      <span class="badge ${g.result}">${badge}</span>
      <div class="game-main">
        <div class="game-top"><strong>${opp}</strong> <span class="muted">as ${g.color}</span></div>
        <div class="muted small">${meta ? esc(meta) + ' · ' : ''}${fmtDate(g.date)}</div>
      </div>
      <div class="game-side">
        <span class="tag">${cap(g.format)}</span>
        <span class="tag ghost">${PLATFORM_LABEL[g.platform]}</span>
        <span class="view-hint">${selected ? 'Viewing' : 'View board'}</span>
      </div>
    </li>`;
}

function render(): void {
  const games = filteredGames();
  const total = allGames().length;
  const wins = games.filter((g) => g.result === 'win').length;
  const draws = games.filter((g) => g.result === 'draw').length;
  const losses = games.length - wins - draws;
  const ratings = [...(state.chesscom?.ratings ?? []), ...(state.lichess?.ratings ?? [])];
  const anyData = state.chesscom || state.lichess;
  const filtersActive = state.formatFilter !== 'all' || state.platformFilter !== 'all';

  const banners: string[] = [];
  for (const p of ['chesscom', 'lichess'] as Platform[]) {
    const err = state.errors[p];
    const warn = state[p]?.warning;
    if (err) {
      banners.push(`
      <div class="banner error">
        <span><strong>${PLATFORM_LABEL[p]}:</strong> ${esc(err)}${state[p] ? ' Showing last cached data.' : ''}</span>
        <button data-action="retry" data-platform="${p}">Retry</button>
      </div>`);
    } else if (warn) {
      banners.push(`
      <div class="banner warn">
        <span><strong>${PLATFORM_LABEL[p]}:</strong> partially loaded — ${esc(warn)}</span>
        <button data-action="retry" data-platform="${p}">Retry</button>
      </div>`);
    }
  }

  const formatCount = (f: FormatFilter) =>
    f === 'all' ? total : allGames().filter((g) => g.format === f).length;
  const platformCount = (p: PlatformFilter) =>
    p === 'all' ? total : allGames().filter((g) => g.platform === p).length;

  const formatTabs = (['all', ...FORMATS] as FormatFilter[])
    .map(
      (f) =>
        `<button class="tab ${state.formatFilter === f ? 'active' : ''}" data-action="format" data-value="${f}">${f === 'all' ? 'All formats' : cap(f)} (${formatCount(f)})</button>`,
    )
    .join('');
  const platformTabs = (['all', 'chesscom', 'lichess'] as PlatformFilter[])
    .map(
      (p) =>
        `<button class="tab ${state.platformFilter === p ? 'active' : ''}" data-action="platform" data-value="${p}">${p === 'all' ? 'Both sites' : PLATFORM_LABEL[p]} (${platformCount(p)})</button>`,
    )
    .join('');

  const game = selectedGame();

  // Tear down the old board before replacing the DOM.
  viewer?.destroy();
  viewer = null;
  viewerGameId = null;

  app.innerHTML = `
    <header>
      <h1>♞ Chess Coach</h1>
      <p class="muted">Your games from Chess.com and Lichess, in one place — click any game to replay it on the board here. Engine analysis and weakness detection are next.</p>
    </header>

    <section class="controls">
      <label>Chess.com
        <input id="chesscom-user" value="${esc(state.chesscomUsername)}" autocomplete="off" spellcheck="false" />
      </label>
      <label>Lichess
        <input id="lichess-user" value="${esc(state.lichessUsername)}" autocomplete="off" spellcheck="false" />
      </label>
      <button class="primary" data-action="refresh" ${state.loading ? 'disabled' : ''}>
        ${state.loading ? 'Fetching…' : 'Refresh'}
      </button>
      <span class="muted small">${state.fromCacheAt ? `Cached ${fmtDate(state.fromCacheAt)}` : ''}</span>
    </section>

    ${banners.join('')}
    ${state.loading && !anyData ? '<p class="muted">Fetching your ratings and recent games…</p>' : ''}

    ${
      ratings.length
        ? `<section><h2>Ratings</h2><div class="cards">${ratings.map(ratingCard).join('')}</div></section>`
        : ''
    }

    ${game ? `<section class="viewer-section" id="viewer-section"><div id="viewer-root"></div></section>` : ''}

    <section>
      <h2>Recent games</h2>
      <div class="tabs">${formatTabs}</div>
      <div class="tabs">${platformTabs}</div>
      ${
        games.length
          ? `<p class="muted">Showing ${games.length} of ${total} games · ${wins}W ${draws}D ${losses}L · ${Math.round(((wins + draws / 2) / games.length) * 100)}% score${
              filtersActive ? ' · <button class="linklike" data-action="clear-filters">Clear filters</button>' : ''
            }</p>
             <ul class="games">${games.map(gameRow).join('')}</ul>`
          : `<p class="muted">${state.loading ? 'Loading games…' : 'No games to show for this filter yet.'}${
              filtersActive ? ' <button class="linklike" data-action="clear-filters">Clear filters</button>' : ''
            }</p>`
      }
    </section>

    <footer class="muted small">
      Data comes live from the Chess.com and Lichess public APIs — no account or password needed.
      Ratings on the two sites use different scales and are not directly comparable.
    </footer>`;

  if (game) mountSelectedViewer(game);
}

function mountSelectedViewer(game: Game): void {
  const root = document.getElementById('viewer-root');
  if (!root) return;
  const key = `${game.platform}:${game.id}`;
  if (!parsedCache.has(key)) parsedCache.set(key, parseGame(game));
  const parsed = parsedCache.get(key)!;
  if (!parsed) {
    root.innerHTML = `
      <div class="viewer-head">
        <div class="viewer-title">vs ${esc(game.opponent)}</div>
        <button data-action="close-viewer">✕ Close</button>
      </div>
      <p class="muted">This game's moves could not be loaded for the board viewer${
        game.url ? ` — <a href="${esc(game.url)}" target="_blank" rel="noopener">open the original game ↗</a>` : ''
      }.</p>`;
    return;
  }
  viewer = mountViewer(root, game, parsed, {
    myName: game.platform === 'chesscom' ? state.chesscomUsername : state.lichessUsername,
    initialPly: state.viewerPly ?? undefined,
    onPly: (ply) => {
      state.viewerPly = ply;
    },
    onClose: () => {
      state.selectedId = null;
      state.viewerPly = null;
      render();
    },
  });
  viewerGameId = key;
}

function openGame(key: string): void {
  if (state.selectedId === key) {
    document.getElementById('viewer-section')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    return;
  }
  state.selectedId = key;
  state.viewerPly = null;
  render();
  document.getElementById('viewer-section')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

async function loadSource(platform: Platform): Promise<void> {
  try {
    const data =
      platform === 'chesscom'
        ? await fetchChessCom(state.chesscomUsername)
        : await fetchLichess(state.lichessUsername);
    // A partial result (e.g. ratings ok, games rate-limited) must not wipe
    // previously cached games/ratings for that source.
    const prev = state[platform];
    if (prev) {
      if (!data.games.length && prev.games.length) data.games = prev.games;
      if (!data.ratings.length && prev.ratings.length) data.ratings = prev.ratings;
    }
    state[platform] = data;
    delete state.errors[platform];
  } catch (err) {
    // Keep whatever we already have (cached data stays on screen and in cache).
    state.errors[platform] = err instanceof Error ? err.message : 'Something went wrong.';
  }
  render(); // show each source as soon as it lands; don't wait for the other
}

async function refresh(only?: Platform): Promise<void> {
  state.loading = true;
  render();
  await Promise.all(only ? [loadSource(only)] : [loadSource('chesscom'), loadSource('lichess')]);
  state.loading = false;
  state.fromCacheAt = null;
  // Never overwrite a good cached source with an empty/failed one.
  const prevCache = loadCache();
  saveCache({
    chesscomUsername: state.chesscomUsername,
    lichessUsername: state.lichessUsername,
    savedAt: new Date().toISOString(),
    chesscom: state.chesscom ?? prevCache?.chesscom ?? null,
    lichess: state.lichess ?? prevCache?.lichess ?? null,
  });
  render();
}

app.addEventListener('click', (e) => {
  const row = (e.target as HTMLElement).closest<HTMLElement>('.game[data-game]');
  if (row?.dataset.game) {
    openGame(row.dataset.game);
    return;
  }
  const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-action]');
  if (!btn) return;
  const { action, value, platform } = btn.dataset;
  if (action === 'format') state.formatFilter = value as FormatFilter;
  else if (action === 'platform') state.platformFilter = value as PlatformFilter;
  else if (action === 'clear-filters') {
    state.formatFilter = 'all';
    state.platformFilter = 'all';
  } else if (action === 'close-viewer') {
    state.selectedId = null;
    state.viewerPly = null;
  } else if (action === 'retry') void refresh(platform as Platform);
  else if (action === 'refresh') {
    state.chesscomUsername =
      (document.getElementById('chesscom-user') as HTMLInputElement).value.trim() || state.chesscomUsername;
    state.lichessUsername =
      (document.getElementById('lichess-user') as HTMLInputElement).value.trim() || state.lichessUsername;
    parsedCache.clear();
    void refresh();
    return;
  } else return;
  render();
});

app.addEventListener('keydown', (e) => {
  const row = (e.target as HTMLElement).closest<HTMLElement>('.game[data-game]');
  if (row?.dataset.game && (e.key === 'Enter' || e.key === ' ')) {
    e.preventDefault();
    openGame(row.dataset.game);
  }
});

document.addEventListener('keydown', (e) => {
  if (!viewer || !viewerGameId) return;
  const tag = (e.target as HTMLElement).tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA') return;
  if (viewer.handleKey(e)) e.preventDefault();
});

// Show cached data instantly, then fetch fresh data in the background.
const cache = loadCache();
if (cache) {
  state.chesscomUsername = cache.chesscomUsername;
  state.lichessUsername = cache.lichessUsername;
  state.chesscom = cache.chesscom;
  state.lichess = cache.lichess;
  state.fromCacheAt = cache.savedAt;
}
render();
void refresh();
