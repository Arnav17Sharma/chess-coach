import { fetchJson, fetchText } from './http';
import { FORMATS, type Format, type Game, type RatingInfo, type SourceData } from '../types';

const API = 'https://lichess.org/api';
const GAMES_PER_FORMAT = 30;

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
}

function parseGame(raw: NdjsonGame, username: string, format: Format): Game | null {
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
  };
}

export async function fetchLichess(username: string): Promise<SourceData> {
  const user = username.trim();
  const profile = await fetchJson<UserResponse>(`${API}/user/${encodeURIComponent(user)}`);

  const ratings: RatingInfo[] = [...FORMATS, 'puzzle' as const].map((format) => {
    const p = profile.perfs?.[format];
    return {
      platform: 'lichess',
      format,
      rating: p?.rating ?? null,
      provisional: Boolean(p?.prov),
      games: p?.games ?? null,
      wins: null,
      draws: null,
      losses: null,
    };
  });

  // One export request per format, serially (Lichess asks for one request at a time).
  const games: Game[] = [];
  for (const format of FORMATS) {
    const text = await fetchText(
      `${API}/games/user/${encodeURIComponent(user)}?max=${GAMES_PER_FORMAT}&perfType=${format}&opening=true&clocks=false&evals=false`,
      { headers: { Accept: 'application/x-ndjson' } },
    );
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      try {
        const g = parseGame(JSON.parse(line) as NdjsonGame, user, format);
        if (g) games.push(g);
      } catch {
        // Skip a malformed line rather than failing the whole source.
      }
    }
  }
  games.sort((a, b) => b.date.localeCompare(a.date));

  return { platform: 'lichess', username, ratings, games, fetchedAt: new Date().toISOString() };
}
