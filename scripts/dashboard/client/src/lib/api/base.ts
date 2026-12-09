export const BASE = import.meta.env.VITE_API_BASE || '/api';
export const JSON_HEADERS = { 'Content-Type': 'application/json' } as const;

/**
 * A failed request, carrying the status and the parsed body.
 *
 * The message is byte-identical to the plain Error this replaced, so every
 * existing `err.message` reader is unaffected; callers that need to BRANCH on
 * a status (a 409 from a conditional save, say) no longer have to pick the
 * body back out of a string.
 */
export class ApiError extends Error {
  status: number;
  /** The parsed JSON body, or undefined when the response was not JSON. */
  body?: Record<string, unknown>;

  constructor(status: number, bodyText: string) {
    super(`${status}: ${bodyText}`);
    this.name = 'ApiError';
    this.status = status;
    try {
      const parsed = JSON.parse(bodyText);
      if (parsed && typeof parsed === 'object') this.body = parsed;
    } catch { /* not JSON -- the message still carries the text */ }
  }
}

export async function fetchJSON<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) {
    const body = await res.text();
    throw new ApiError(res.status, body);
  }
  return res.json();
}

// Trigger a browser download of an attachment URL (same-origin). A hidden
// anchor rather than fetch+blob, so the browser owns the transfer and the
// server's Content-Disposition still supplies the filename; `suggestedName` is
// the fallback the anchor offers when the response carries no disposition.
export function triggerDownload(url: string, suggestedName?: string) {
  const a = document.createElement('a');
  a.href = url;
  a.rel = 'noopener';
  if (suggestedName) a.download = suggestedName;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

// Simple resource ID URL builder (no by-name branching)
export const idUrl = (resource: string, id: string, suffix = '') =>
  `${BASE}/${resource}/${encodeURIComponent(id)}${suffix}`;

// Generic resource URL builder (with by-name branching for slash-containing names)
export function resourceUrl(
  resource: string,
  name: string,
  suffix = '',
  queryParams?: Record<string, string | number>
): string {
  const basePath = name.includes('/')
    ? `${BASE}/${resource}/by-name/${name}`
    : `${BASE}/${resource}/${encodeURIComponent(name)}`;

  const query = queryParams
    ? '?' + new URLSearchParams(
        Object.entries(queryParams).map(([k, v]) => [k, String(v)])
      ).toString()
    : '';

  return `${basePath}${suffix}${query}`;
}
