export type Platform = 'chesscom' | 'lichess';
export type Format = 'rapid' | 'blitz' | 'bullet';
export type GameResult = 'win' | 'draw' | 'loss';

export const FORMATS: Format[] = ['rapid', 'blitz', 'bullet'];

export interface RatingInfo {
  platform: Platform;
  /** 'puzzle' is shown for context; it is not a playing format. */
  format: Format | 'puzzle';
  rating: number | null;
  provisional: boolean;
  games: number | null;
  wins: number | null;
  draws: number | null;
  losses: number | null;
}

export interface Game {
  id: string;
  platform: Platform;
  format: Format;
  /** ISO timestamp of when the game ended (or started, if end is unknown). */
  date: string;
  color: 'white' | 'black';
  opponent: string;
  opponentRating: number | null;
  myRating: number | null;
  result: GameResult;
  opening: string | null;
  timeControl: string | null;
  url: string | null;
  /** Full PGN when the source provides it (Chess.com); SAN move list on Lichess. */
  pgn: string | null;
}

export interface SourceData {
  platform: Platform;
  username: string;
  ratings: RatingInfo[];
  games: Game[];
  fetchedAt: string;
}

export interface SourceError {
  platform: Platform;
  message: string;
}
