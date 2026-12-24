/**
 * Live endpoints must never be served from an edge or browser cache: the CDN in front of the site keeps
 * `/api/*` answers for hours regardless of the server's own Cache-Control, which would show old threats as
 * current. A time bucket in the query makes every bucket a new cache entry, while all clients asking within
 * the same bucket still share one. The service worker drops `_t` from its cache keys (see public/sw.js).
 */
export function liveUrl(url: string, bucketMs = 15_000, now = Date.now()): string {
  return `${url}${url.includes("?") ? "&" : "?"}_t=${Math.floor(now / bucketMs)}`;
}

/** For answers that must be unique per request (clock sync, proof-of-work challenge). */
export function onceUrl(url: string): string {
  return `${url}${url.includes("?") ? "&" : "?"}_t=${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}
