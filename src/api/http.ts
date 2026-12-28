/** Fetch with a timeout and human-readable errors. */
export async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetchWithTimeout(url, init);
  return (await res.json()) as T;
}

export async function fetchText(url: string, init?: RequestInit): Promise<string> {
  const res = await fetchWithTimeout(url, init);
  return await res.text();
}

async function fetchWithTimeout(url: string, init?: RequestInit): Promise<Response> {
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
  if (res.status === 429) throw new Error('Rate limited — wait a minute and retry.');
  if (!res.ok) throw new Error(`Request failed (HTTP ${res.status}).`);
  return res;
}
