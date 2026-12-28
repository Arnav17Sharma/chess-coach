import type { PositionEval } from './types';
import { POSITION_CAP_MS } from './types';
// Lite single-threaded Stockfish 17.1 (small NNUE embedded, ~7.3 MB wasm).
// Single-threaded because GitHub Pages cannot set COOP/COEP headers, so
// SharedArrayBuffer / multithreaded builds would not run there.
// These ?url imports are just strings — nothing is downloaded until the
// worker is created on the first analysis request.
import engineJsUrl from 'stockfish/src/stockfish-17.1-lite-single-03e3232.js?url';
import engineWasmUrl from 'stockfish/src/stockfish-17.1-lite-single-03e3232.wasm?url';

/**
 * Minimal UCI client for the Stockfish Web Worker.
 *
 * The nmrugg stockfish.js worker takes its wasm location from the URL hash:
 *   new Worker("<engine>.js#<wasmUrl>")
 * (No ",worker" suffix — that suffix marks Stockfish's internal pthread
 * child workers and makes the main worker skip initialization.)
 * Searches are serialized (one at a time); each resolves on `bestmove`
 * with the last `info` line seen, normalized to White's perspective.
 */

interface PendingSearch {
  fen: string;
  resolve: (ev: PositionEval) => void;
  reject: (err: Error) => void;
  latest: { depth: number; cp: number | null; mate: number | null; pv: string[] } | null;
  capTimer: number | null;
}

let worker: Worker | null = null;
let ready: Promise<void> | null = null;
let pending: PendingSearch | null = null;
let queue: Promise<unknown> = Promise.resolve();

function failAll(err: Error): void {
  if (pending) {
    if (pending.capTimer != null) window.clearTimeout(pending.capTimer);
    pending.reject(err);
    pending = null;
  }
  worker?.terminate();
  worker = null;
  ready = null;
}

function ensureWorker(): Promise<void> {
  if (ready) return ready;
  ready = new Promise<void>((resolve, reject) => {
    let w: Worker;
    try {
      w = new Worker(`${engineJsUrl}#${encodeURIComponent(engineWasmUrl)}`);
    } catch (err) {
      ready = null;
      reject(err instanceof Error ? err : new Error('Could not start the engine worker.'));
      return;
    }
    worker = w;
    const loadTimer = window.setTimeout(() => {
      failAll(new Error('Stockfish took too long to load (the engine download is ~7 MB). Check your connection and retry.'));
      reject(new Error('Stockfish load timed out.'));
    }, 60_000);

    w.onerror = () => {
      window.clearTimeout(loadTimer);
      const err = new Error('Stockfish failed to load or crashed.');
      failAll(err);
      reject(err);
    };

    let stage: 'uci' | 'ready' | 'done' = 'uci';
    w.onmessage = (e: MessageEvent) => {
      const line = String(e.data ?? '').trim();
      if (!line) return;
      if (stage === 'uci') {
        if (line === 'uciok') {
          stage = 'ready';
          w.postMessage('setoption name Hash value 64');
          w.postMessage('isready');
        }
        return;
      }
      if (stage === 'ready') {
        if (line === 'readyok') {
          stage = 'done';
          window.clearTimeout(loadTimer);
          w.onmessage = onEngineLine;
          resolve();
        }
        return;
      }
    };
    w.postMessage('uci');
  });
  return ready;
}

function onEngineLine(e: MessageEvent): void {
  const line = String(e.data ?? '').trim();
  if (!pending || !line) return;
  if (line.startsWith('info ') && line.includes(' pv ')) {
    const depth = Number(line.match(/\bdepth (\d+)/)?.[1] ?? 0);
    const multipv = Number(line.match(/\bmultipv (\d+)/)?.[1] ?? 1);
    if (multipv !== 1) return;
    const cpMatch = line.match(/\bscore cp (-?\d+)/);
    const mateMatch = line.match(/\bscore mate (-?\d+)/);
    const pv = line.split(' pv ')[1]?.trim().split(/\s+/) ?? [];
    // Keep the deepest info; ignore bound-only lines without a score.
    if ((cpMatch || mateMatch) && (!pending.latest || depth >= pending.latest.depth)) {
      pending.latest = {
        depth,
        cp: cpMatch ? Number(cpMatch[1]) : null,
        mate: mateMatch ? Number(mateMatch[1]) : null,
        pv,
      };
    }
    return;
  }
  if (line.startsWith('bestmove')) {
    const p = pending;
    pending = null;
    if (p.capTimer != null) window.clearTimeout(p.capTimer);
    const best = line.split(/\s+/)[1];
    const blackToMove = p.fen.split(' ')[1] === 'b';
    const sign = blackToMove ? -1 : 1;
    const latest = p.latest;
    if (!latest) {
      // No info line (e.g. immediate mate/stalemate the caller missed).
      p.resolve({ cp: 0, mate: null, bestMove: best && best !== '(none)' ? best : null, pv: [], depth: 0 });
      return;
    }
    p.resolve({
      cp: latest.cp != null ? latest.cp * sign : null,
      mate: latest.mate != null ? latest.mate * sign : null,
      bestMove: best && best !== '(none)' ? best : (latest.pv[0] ?? null),
      pv: latest.pv,
      depth: latest.depth,
    });
  }
}

/** Stop the current search (its promise still resolves with latest info). */
export function stopSearch(): void {
  worker?.postMessage('stop');
}

/**
 * Evaluate one FEN at `depth`, soft-capped at `capMs`.
 * Serialized behind any search already running.
 */
export function evaluateFen(fen: string, depth: number, capMs = POSITION_CAP_MS): Promise<PositionEval> {
  const run = async (): Promise<PositionEval> => {
    await ensureWorker();
    return new Promise<PositionEval>((resolve, reject) => {
      pending = { fen, resolve, reject, latest: null, capTimer: null };
      pending.capTimer = window.setTimeout(() => stopSearch(), capMs);
      worker!.postMessage(`position fen ${fen}`);
      worker!.postMessage(`go depth ${depth}`);
    });
  };
  const result = queue.then(run, run);
  queue = result.catch(() => undefined);
  return result;
}

/** True once the worker has been created (engine download started). */
export function engineStarted(): boolean {
  return worker != null;
}
