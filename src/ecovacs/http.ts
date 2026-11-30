const TIMEOUT_MS = 15_000;

/**
 * A reply from the Ecovacs cloud: JSON with no published schema, checked
 * field by field where it is read
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Json = any;

/**
 * Fetch JSON, once more after a 502 - the Ecovacs servers give one now and
 * then. Any other failed HTTP status is an error.
 */
async function fetchJson(url: string, init: RequestInit = {}): Promise<Json> {
  // One deadline for all tries, so a retry never stretches the wait
  const signal = AbortSignal.timeout(TIMEOUT_MS);

  for (let attempt = 1; ; attempt++) {
    const response = await fetch(url, { ...init, signal });

    if (response.status === 502 && attempt < 3) {
      continue;
    }

    if (!response.ok) {
      throw new Error(`HTTP ${response.status} from ${new URL(url).host}`);
    }

    return response.json();
  }
}

export function getJson(
  url: string,
  query: Record<string, string>,
): Promise<Json> {
  return fetchJson(`${url}?${new URLSearchParams(query)}`);
}

export function postJson(url: string, body: unknown): Promise<Json> {
  return fetchJson(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}
