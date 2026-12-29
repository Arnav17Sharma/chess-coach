import { fetchJson, fetchText } from './http';
import { FORMATS, type Format, type Game, type RatingInfo, type SourceData } from '../types';

const API = 'https://lichess.org/api';
/** One combined export for all formats (Lichess rate-limits aggressively;
 *  v0.1 made 4 calls per load and regularly hit HTTP 429). We fetch a deep
 *  slice and cap per format client-side. */
const EXPORT_MAX = 200;
const KEEP_PER_FORMAT = 30;

interface Perf {
  rating?: number;
  games?: number;
  prov?: boolean;
}
interface UserResponse {
  username?: string;
  perfs?: Partial<Record<Format | 'puzzle', Perf>>;
}

interface NdjsonGame {
  id: string;
  speed?: string;
  createdAt?: number;
  lastMoveAt?: number;
  status?: string;
  winner?: 'white' | 'black';
  players?: {
    white?: { user?: { name?: string }; rating?: number };
    black?: { user?: { name?: string }; rating?: number };
  };
  opening?: { name?: string; eco?: string };
  moves?: string;
  clock?: { initial?: number; increment?: number };
  /** Centiseconds remaining after each ply (present with clocks=true). */
  clocks?: number[];
}

function parseGame(raw: NdjsonGame, username: string): Game | null {
  const format = raw.speed as Format;
  if (!FORMATS.includes(format)) return null;
  const meWhite =
    (raw.players?.white?.user?.name ?? '').toLowerCase() === username.toLowerCase();
  const me = meWhite ? raw.players?.white : raw.players?.black;
  const opp = meWhite ? raw.players?.black : raw.players?.white;
  if (!me || !opp) return null;
  const myColor = meWhite ? 'white' : 'black';
  const result = !raw.winner ? 'draw' : raw.winner === myColor ? 'win' : 'loss';
  const tc = raw.clock
    ? `${Math.round((raw.clock.initial ?? 0) / 60)}+${raw.clock.increment ?? 0}`
    : null;
  return {
    id: raw.id,
    platform: 'lichess',
    format,
    date: new Date(raw.lastMoveAt ?? raw.createdAt ?? 0).toISOString(),
    color: myColor,
    opponent: opp.user?.name ?? 'Anonymous',
    opponentRating: opp.rating ?? null,
    myRating: me.rating ?? null,
    result,
    opening: raw.opening?.name ?? null,
    timeControl: tc,
    url: `https://lichess.org/${raw.id}`,
    pgn: raw.moves ?? null,
    white: raw.players?.white?.user?.name ?? 'Anonymous',
    black: raw.players?.black?.user?.name ?? 'Anonymous',
    whiteRating: raw.players?.white?.rating ?? null,
    blackRating: raw.players?.black?.rating ?? null,
    score: !raw.winner ? '½-½' : raw.winner === 'white' ? '1-0' : '0-1',
    clocks: Array.isArray(raw.clocks) && raw.clocks.length
      ? raw.clocks.map((cs) => (typeof cs === 'number' ? cs / 100 : null))
      : null,
    baseSeconds: raw.clock?.initial ?? null,
  };
}

export async function fetchLichess(username: string): Promise<SourceData> {
  const user = username.trim();
  const warnings: string[] = [];

  // Two requests total, serially, each retried with backoff on 429/5xx.
  // Ratings and games fail independently: one succeeding still renders.
  let ratings: RatingInfo[] = [];
  try {
    const profile = await fetchJson<UserResponse>(
      `${API}/user/${encodeURIComponent(user)}`,
      undefined,
      { retries: 2 },
    );
    ratings = [...FORMATS, 'puzzle' as const].map((format) => {
      const p = profile.perfs?.[format];
      return {
        platform: 'lichess' as const,
        format,
        rating: p?.rating ?? null,
        provisional: Boolean(p?.prov),
        games: p?.games ?? null,
        wins: null,
        draws: null,
        losses: null,
      };
    });
  } catch (err) {
    warnings.push(`ratings failed (${err instanceof Error ? err.message : 'error'})`);
  }

  let games: Game[] = [];
  try {
    const text = await fetchText(
      `${API}/games/user/${encodeURIComponent(user)}?max=${EXPORT_MAX}` +
        `&perfType=${FORMATS.join(',')}&opening=true&clocks=true&evals=false`,
      { headers: { Accept: 'application/x-ndjson' } },
      { retries: 2 },
    );
    const parsed: Game[] = [];
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      try {
        const g = parseGame(JSON.parse(line) as NdjsonGame, user);
        if (g) parsed.push(g);
      } catch {
        // Skip a malformed line rather than failing the whole source.
      }
    }
    parsed.sort((a, b) => b.date.localeCompare(a.date));
    const kept = new Map<Format, number>();
    games = parsed.filter((g) => {
      const n = kept.get(g.format) ?? 0;
      if (n >= KEEP_PER_FORMAT) return false;
      kept.set(g.format, n + 1);
      return true;
    });
  } catch (err) {
    warnings.push(`games failed (${err instanceof Error ? err.message : 'error'})`);
  }

  if (!ratings.length && !games.length) {
    throw new Error(warnings.join('; ') || 'Lichess request failed.');
  }
  return {
    platform: 'lichess',
    username,
    ratings,
    games,
    fetchedAt: new Date().toISOString(),
    ...(warnings.length ? { warning: warnings.join('; ') } : {}),
  };
}
