import { fetchJson } from './http';
import { FORMATS, type Format, type Game, type GameResult, type RatingInfo, type SourceData } from '../types';

const API = 'https://api.chess.com/pub';
/** Keep walking monthly archives until every format has this many games. */
const TARGET_PER_FORMAT = 25;
const MAX_MONTHS = 12;

interface StatsSection {
  last?: { rating?: number };
  record?: { win?: number; loss?: number; draw?: number };
}
interface StatsResponse {
  chess_rapid?: StatsSection;
  chess_blitz?: StatsSection;
  chess_bullet?: StatsSection;
  tactics?: { highest?: { rating?: number }; lowest?: { rating?: number } };
}

interface ArchiveGame {
  url?: string;
  pgn?: string;
  time_control?: string;
  time_class?: string;
  end_time?: number;
  rated?: boolean;
  white?: { username?: string; rating?: number; result?: string };
  black?: { username?: string; rating?: number; result?: string };
}

const DRAW_RESULTS = new Set([
  'agreed',
  'repetition',
  'stalemate',
  'insufficient',
  '50move',
  'timevsinsufficient',
]);

function toResult(code: string | undefined): GameResult {
  if (code === 'win') return 'win';
  if (code && DRAW_RESULTS.has(code)) return 'draw';
  return 'loss';
}

/** Chess.com PGNs carry [ECOUrl "https://www.chess.com/openings/Sicilian-Defense-..."] */
function openingFromPgn(pgn: string | undefined): string | null {
  if (!pgn) return null;
  const m = pgn.match(/\[ECOUrl "[^"]*\/openings\/([^"]+)"\]/);
  if (!m) return null;
  const name = decodeURIComponent(m[1]).replace(/-/g, ' ').trim();
  return name || null;
}

/** Per-ply clock remaining (seconds) from PGN [%clk h:mm:ss.t] tags. */
function clocksFromPgn(pgn: string | undefined): (number | null)[] | null {
  if (!pgn) return null;
  const clocks: (number | null)[] = [];
  for (const m of pgn.matchAll(/\[%clk (\d+):(\d+):(\d+(?:\.\d+)?)\]/g)) {
    clocks.push(Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]));
  }
  return clocks.length ? clocks : null;
}

/** Base seconds from a Chess.com time_control like "600" or "600+5". */
function baseSecondsFromTc(tc: string | undefined): number | null {
  if (!tc) return null;
  const base = Number(tc.split('+')[0]);
  return Number.isFinite(base) && base > 0 ? base : null;
}

function parseGame(raw: ArchiveGame, username: string): Game | null {
  const format = raw.time_class as Format;
  if (!FORMATS.includes(format)) return null; // skip daily / variants
  const meWhite = (raw.white?.username ?? '').toLowerCase() === username.toLowerCase();
  const me = meWhite ? raw.white : raw.black;
  const opp = meWhite ? raw.black : raw.white;
  if (!me || !opp) return null;
  return {
    id: raw.url ?? `${raw.end_time}-${opp.username}`,
    platform: 'chesscom',
    format,
    date: new Date((raw.end_time ?? 0) * 1000).toISOString(),
    color: meWhite ? 'white' : 'black',
    opponent: opp.username ?? 'Unknown',
    opponentRating: opp.rating ?? null,
    myRating: me.rating ?? null,
    result: toResult(me.result),
    opening: openingFromPgn(raw.pgn),
    timeControl: raw.time_control ?? null,
    url: raw.url ?? null,
    pgn: raw.pgn ?? null,
    white: raw.white?.username ?? 'Unknown',
    black: raw.black?.username ?? 'Unknown',
    whiteRating: raw.white?.rating ?? null,
    blackRating: raw.black?.rating ?? null,
    score:
      raw.white?.result === 'win'
        ? '1-0'
        : raw.black?.result === 'win'
          ? '0-1'
          : '½-½',
    clocks: clocksFromPgn(raw.pgn),
    baseSeconds: baseSecondsFromTc(raw.time_control),
  };
}

export async function fetchChessCom(username: string): Promise<SourceData> {
  const user = username.trim().toLowerCase();
  const warnings: string[] = [];
  // Ratings and games fail independently: one succeeding still renders.
  let stats: StatsResponse = {};
  try {
    stats = await fetchJson<StatsResponse>(`${API}/player/${encodeURIComponent(user)}/stats`, undefined, { retries: 1 });
  } catch (err) {
    warnings.push(`ratings failed (${err instanceof Error ? err.message : 'error'})`);
  }

  const ratings: RatingInfo[] = FORMATS.map((format) => {
    const s = stats[`chess_${format}` as keyof StatsResponse] as StatsSection | undefined;
    const rec = s?.record;
    const games =
      rec && (rec.win != null || rec.loss != null || rec.draw != null)
        ? (rec.win ?? 0) + (rec.loss ?? 0) + (rec.draw ?? 0)
        : null;
    return {
      platform: 'chesscom',
      format,
      rating: s?.last?.rating ?? null,
      provisional: false,
      games,
      wins: rec?.win ?? null,
      draws: rec?.draw ?? null,
      losses: rec?.loss ?? null,
    };
  });
  if (stats.tactics?.highest?.rating != null) {
    ratings.push({
      platform: 'chesscom',
      format: 'puzzle',
      rating: stats.tactics.highest.rating,
      provisional: false,
      games: null,
      wins: null,
      draws: null,
      losses: null,
    });
  }

  // Walk monthly archives newest-first, serially (Chess.com asks for serial access).
  const games: Game[] = [];
  try {
    const { archives } = await fetchJson<{ archives: string[] }>(
      `${API}/player/${encodeURIComponent(user)}/games/archives`,
      undefined,
      { retries: 1 },
    );
    const months = [...(archives ?? [])].reverse().slice(0, MAX_MONTHS);
    for (const monthUrl of months) {
      const perFormat = FORMATS.map((f) => games.filter((g) => g.format === f).length);
      if (perFormat.every((n) => n >= TARGET_PER_FORMAT)) break;
      const data = await fetchJson<{ games: ArchiveGame[] }>(monthUrl, undefined, { retries: 1 });
      for (const raw of data.games ?? []) {
        const g = parseGame(raw, user);
        if (g) games.push(g);
      }
    }
  } catch (err) {
    warnings.push(`games failed (${err instanceof Error ? err.message : 'error'})`);
  }
  games.sort((a, b) => b.date.localeCompare(a.date));

  const hasRatings = ratings.some((r) => r.rating != null);
  if (!hasRatings && !games.length) {
    throw new Error(warnings.join('; ') || 'Chess.com request failed.');
  }
  return {
    platform: 'chesscom',
    username,
    ratings: hasRatings ? ratings : [],
    games,
    fetchedAt: new Date().toISOString(),
    ...(warnings.length ? { warning: warnings.join('; ') } : {}),
  };
}
