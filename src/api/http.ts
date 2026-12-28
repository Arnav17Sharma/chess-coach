/** Fetch with a timeout, optional 429/5xx backoff retries, readable errors. */

export interface FetchOptions {
  /** Extra attempts after a 429/5xx, with backoff between them. */
  retries?: number;
}

const BACKOFF_MS = [2_500, 7_000, 15_000];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function fetchJson<T>(url: string, init?: RequestInit, opts?: FetchOptions): Promise<T> {
  const res = await fetchWithRetry(url, init, opts);
  return (await res.json()) as T;
}

export async function fetchText(url: string, init?: RequestInit, opts?: FetchOptions): Promise<string> {
  const res = await fetchWithRetry(url, init, opts);
  return await res.text();
}

async function fetchWithRetry(url: string, init: RequestInit | undefined, opts?: FetchOptions): Promise<Response> {
  const retries = opts?.retries ?? 0;
  for (let attempt = 0; ; attempt++) {
    try {
      return await fetchOnce(url, init);
    } catch (err) {
      const retryable = err instanceof RetryableError;
      if (!retryable || attempt >= retries) {
        throw err instanceof RetryableError ? new Error(err.message) : err;
      }
      await sleep(BACKOFF_MS[Math.min(attempt, BACKOFF_MS.length - 1)]);
    }
  }
}

class RetryableError extends Error {}

async function fetchOnce(url: string, init?: RequestInit): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20_000);
  let res: Response;
  try {
    res = await fetch(url, { ...init, signal: controller.signal });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new Error('Request timed out — the site may be slow or unreachable.');
    }
    // TypeError here usually means network failure or a CORS block.
    throw new Error('Network error (offline, or the API blocked the browser request).');
  } finally {
    clearTimeout(timer);
  }
  if (res.status === 404) throw new Error('User not found — check the username.');
  if (res.status === 429) throw new RetryableError('Rate limited — wait a minute and retry.');
  if (res.status >= 500) throw new RetryableError(`Request failed (HTTP ${res.status}).`);
  if (!res.ok) throw new Error(`Request failed (HTTP ${res.status}).`);
  return res;
}
