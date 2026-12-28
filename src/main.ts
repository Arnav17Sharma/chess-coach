import './style.css';
import { fetchChessCom } from './api/chesscom';
import { fetchLichess } from './api/lichess';
import { loadCache, saveCache } from './cache';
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
};

const app = document.getElementById('app')!;

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

const PLATFORM_LABEL: Record<Platform, string> = { chesscom: 'Chess.com', lichess: 'Lichess' };
const cap = (s: string) => s[0].toUpperCase() + s.slice(1);

function fmtDate(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

function filteredGames(): Game[] {
  const all = [...(state.chesscom?.games ?? []), ...(state.lichess?.games ?? [])];
  return all
    .filter((g) => state.formatFilter === 'all' || g.format === state.formatFilter)
    .filter((g) => state.platformFilter === 'all' || g.platform === state.platformFilter)
    .sort((a, b) => b.date.localeCompare(a.date));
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
  const link = g.url ? `<a href="${esc(g.url)}" target="_blank" rel="noopener">View ↗</a>` : '';
  return `
    <li class="game">
      <span class="badge ${g.result}">${badge}</span>
      <div class="game-main">
        <div class="game-top"><strong>${opp}</strong> <span class="muted">as ${g.color}</span></div>
        <div class="muted small">${meta ? esc(meta) + ' · ' : ''}${fmtDate(g.date)}</div>
      </div>
      <div class="game-side">
        <span class="tag">${cap(g.format)}</span>
        <span class="tag ghost">${PLATFORM_LABEL[g.platform]}</span>
        ${link}
      </div>
    </li>`;
}

function render(): void {
  const games = filteredGames();
  const wins = games.filter((g) => g.result === 'win').length;
  const draws = games.filter((g) => g.result === 'draw').length;
  const losses = games.length - wins - draws;
  const ratings = [...(state.chesscom?.ratings ?? []), ...(state.lichess?.ratings ?? [])];
  const anyData = state.chesscom || state.lichess;

  const errorBanners = (Object.entries(state.errors) as [Platform, string][])
    .map(
      ([p, msg]) => `
      <div class="banner error">
        <span><strong>${PLATFORM_LABEL[p]}:</strong> ${esc(msg)}${state[p] ? ' Showing last cached data.' : ''}</span>
        <button data-action="retry" data-platform="${p}">Retry</button>
      </div>`,
    )
    .join('');

  const formatTabs = (['all', ...FORMATS] as FormatFilter[])
    .map(
      (f) =>
        `<button class="tab ${state.formatFilter === f ? 'active' : ''}" data-action="format" data-value="${f}">${f === 'all' ? 'All formats' : cap(f)}</button>`,
    )
    .join('');
  const platformTabs = (['all', 'chesscom', 'lichess'] as PlatformFilter[])
    .map(
      (p) =>
        `<button class="tab ${state.platformFilter === p ? 'active' : ''}" data-action="platform" data-value="${p}">${p === 'all' ? 'Both sites' : PLATFORM_LABEL[p]}</button>`,
    )
    .join('');

  app.innerHTML = `
    <header>
      <h1>♞ Chess Coach</h1>
      <p class="muted">Your games from Chess.com and Lichess, in one place. Engine analysis and weakness detection arrive in v0.2.</p>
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

    ${errorBanners}
    ${state.loading && !anyData ? '<p class="muted">Fetching your ratings and recent games…</p>' : ''}

    ${
      ratings.length
        ? `<section><h2>Ratings</h2><div class="cards">${ratings.map(ratingCard).join('')}</div></section>`
        : ''
    }

    <section>
      <h2>Recent games</h2>
      <div class="tabs">${formatTabs}</div>
      <div class="tabs">${platformTabs}</div>
      ${
        games.length
          ? `<p class="muted">${games.length} games shown · ${wins}W ${draws}D ${losses}L${
              games.length ? ` · ${Math.round(((wins + draws / 2) / games.length) * 100)}% score` : ''
            }</p>
             <ul class="games">${games.map(gameRow).join('')}</ul>`
          : `<p class="muted">${state.loading ? 'Loading games…' : 'No games to show for this filter yet.'}</p>`
      }
    </section>

    <footer class="muted small">
      Data comes live from the Chess.com and Lichess public APIs — no account or password needed.
      Ratings on the two sites use different scales and are not directly comparable.
    </footer>`;
}

async function loadSource(platform: Platform): Promise<void> {
  try {
    const data =
      platform === 'chesscom'
        ? await fetchChessCom(state.chesscomUsername)
        : await fetchLichess(state.lichessUsername);
    state[platform] = data;
    delete state.errors[platform];
  } catch (err) {
    state.errors[platform] = err instanceof Error ? err.message : 'Something went wrong.';
  }
}

async function refresh(only?: Platform): Promise<void> {
  state.loading = true;
  render();
  // Sources load independently: one failing must not blank the other.
  await Promise.all(only ? [loadSource(only)] : [loadSource('chesscom'), loadSource('lichess')]);
  state.loading = false;
  state.fromCacheAt = null;
  saveCache({
    chesscomUsername: state.chesscomUsername,
    lichessUsername: state.lichessUsername,
    savedAt: new Date().toISOString(),
    chesscom: state.chesscom,
    lichess: state.lichess,
  });
  render();
}

app.addEventListener('click', (e) => {
  const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-action]');
  if (!btn) return;
  const { action, value, platform } = btn.dataset;
  if (action === 'format') state.formatFilter = value as FormatFilter;
  else if (action === 'platform') state.platformFilter = value as PlatformFilter;
  else if (action === 'retry') void refresh(platform as Platform);
  else if (action === 'refresh') {
    state.chesscomUsername =
      (document.getElementById('chesscom-user') as HTMLInputElement).value.trim() || state.chesscomUsername;
    state.lichessUsername =
      (document.getElementById('lichess-user') as HTMLInputElement).value.trim() || state.lichessUsername;
    void refresh();
    return;
  } else return;
  render();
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
