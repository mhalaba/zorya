/**
 * HTTP & network hardening shared by the API:
 * - security headers (CSP, HSTS, CORP, COOP, Permissions-Policy),
 * - per-IP / IPv6-/64 rate limits with bounded LRU eviction (immune to subnet spray DoS) and safe CF header trust,
 * - outbound URL & DNS SSRF protection (blocks loopback, RFC1918, link-local 169.254/16, ULA),
 * - DNS-rebinding-safe LAN guard for /api/archive and /api/metrics,
 * - WebSocket Origin validation,
 * - stateless HMAC SHA-256 Proof-of-Work challenge/verifier for anonymous write endpoints.
 */

import crypto from "node:crypto";
import dns from "node:dns/promises";
import net from "node:net";

/** Expand an IPv6 literal into eight 4-hex-digit lowercase groups, or null if invalid. */
function expandIpv6(raw) {
  const clean = String(raw || "").toLowerCase().replace(/%.+$/, "");
  if (!net.isIPv6(clean)) return null;
  // Handle embedded IPv4 tail (e.g. ::ffff:192.168.1.1)
  let addr = clean;
  const v4Match = addr.match(/:(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4Match) {
    const [, a, b, c, d] = v4Match.map(Number);
    const hi = ((a << 8) | b).toString(16);
    const lo = ((c << 8) | d).toString(16);
    addr = `${addr.slice(0, v4Match.index)}:${hi}:${lo}`;
  }
  const halves = addr.split("::");
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const fill = halves.length === 2 ? 8 - left.length - right.length : 0;
  if (fill < 0) return null;
  const groups = [...left, ...Array(fill).fill("0"), ...right];
  if (groups.length !== 8) return null;
  return groups.map((g) => g.padStart(4, "0"));
}

/** True when `ip` is loopback, RFC1918, CGNAT, link-local/cloud-metadata, ULA, multicast or unspecified. */
export function isPrivateIp(rawIp) {
  const s = String(rawIp || "").trim().replace(/^\[|\]$/g, "").replace(/%.+$/, "");
  if (!s) return true;
  const v4Mapped = s.replace(/^::ffff:/i, "");
  if (net.isIPv4(v4Mapped)) {
    const [a, b] = v4Mapped.split(".").map(Number);
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true; // link-local & cloud IMDS (169.254.169.254)
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // RFC6598 CGNAT
    if (a === 198 && (b === 18 || b === 19)) return true;
    if (a >= 224) return true; // multicast & reserved
    return false;
  }
  const g = expandIpv6(s);
  if (!g) return true;
  // :: / ::1
  if (g.slice(0, 7).every((x) => x === "0000") && (g[7] === "0000" || g[7] === "0001")) return true;
  // ::ffff:w.x.y.z (hex form after expansion)
  if (g.slice(0, 5).every((x) => x === "0000") && g[5] === "ffff") {
    const hi = Number.parseInt(g[6], 16);
    const lo = Number.parseInt(g[7], 16);
    return isPrivateIp(`${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`);
  }
  const first = Number.parseInt(g[0], 16);
  if ((first & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA
  if ((first & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((first & 0xff00) === 0xff00) return true; // ff00::/8 multicast
  if (g[0] === "2001" && g[1] === "0db8") return true; // documentation prefix
  return false;
}

/** True strictly for LAN/loopback client sockets (excludes CGNAT 100.64/10 and multicast). */
export function isLanSocketIp(rawIp) {
  const ip = String(rawIp || "").trim().replace(/^::ffff:/i, "").replace(/%.+$/, "");
  return /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|::1$|f[cd][0-9a-f]{2}:|fe80:)/i.test(ip);
}

/**
 * Normalise an IP for rate-limit and connection buckets:
 * - IPv4 / IPv4-mapped IPv6 → exact dotted quad,
 * - IPv6 → /64 prefix (`aaaa:bbbb:cccc:dddd::/64`) so rotating within one /64 allocation shares one quota.
 */
export function normalizeIpKey(rawIp) {
  const s = String(rawIp || "").trim().replace(/^\[|\]$/g, "").replace(/^::ffff:/i, "").replace(/%.+$/, "");
  if (!s) return "?";
  if (net.isIPv4(s)) return s;
  const g = expandIpv6(s);
  if (!g) return s.slice(0, 64);
  if (g.slice(0, 5).every((x) => x === "0000") && g[5] === "ffff") {
    const hi = Number.parseInt(g[6], 16);
    const lo = Number.parseInt(g[7], 16);
    return `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
  }
  return `${g.slice(0, 4).join(":")}::/64`;
}

/**
 * Client address: Cloudflare's `CF-Connecting-IP` is trusted ONLY when `trustCf` is enabled
 * AND the immediate TCP peer is a local/private proxy (e.g. cloudflared on loopback/bridge)
 * AND the header contains a syntactically valid IP address.
 */
export function clientIp(req, { trustCf = process.env.ZORYA_TRUST_CF !== "0" } = {}) {
  const peer = String(req?.socket?.remoteAddress || "").replace(/^::ffff:/i, "");
  if (trustCf && (!peer || isLanSocketIp(peer))) {
    const cf = req?.headers?.["cf-connecting-ip"];
    if (typeof cf === "string" && cf.length <= 64) {
      const trimmed = cf.trim();
      if (net.isIP(trimmed) !== 0) return trimmed;
    }
  }
  return peer;
}

/**
 * Fixed-window counter per IP (IPv6 /64). `max` requests per `windowMs`; over the limit → 429 with Retry-After.
 * Memory is strictly bounded at `maxKeys` using O(1) Map LRU eviction so an address-spray attack cannot lock out
 * new legitimate users globally.
 */
export function rateLimit({ windowMs, max, maxKeys = 50_000, name = "api", trustCf } = {}) {
  const hits = new Map();
  let windowStart = Date.now();
  return (req, res, next) => {
    const now = Date.now();
    if (now - windowStart >= windowMs) {
      hits.clear();
      windowStart = now;
    }
    const key = normalizeIpKey(clientIp(req, { trustCf }));
    const prev = hits.get(key) || 0;
    const n = prev + 1;
    if (prev > 0) {
      hits.delete(key);
    } else if (hits.size >= maxKeys) {
      const oldest = hits.keys().next().value;
      if (oldest !== undefined) hits.delete(oldest);
    }
    hits.set(key, n);
    if (n > max) {
      res.setHeader("Retry-After", String(Math.max(1, Math.ceil((windowMs - (now - windowStart)) / 1000))));
      return res.status(429).json({ error: `za dużo zapytań (${name})` });
    }
    next();
  };
}

const CSP = [
  "default-src 'self'",
  "img-src 'self' data: blob: https://tiles.openfreemap.org",
  "font-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "script-src 'self'",
  "connect-src 'self' https://tiles.openfreemap.org",
  "worker-src 'self' blob:",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

/** Headers for every response. CSP & HSTS only in production (Vite dev injects inline scripts over HTTP). */
export function securityHeaders({ isProd }) {
  return (req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
    res.setHeader("Permissions-Policy", "camera=(), microphone=(), payment=(), usb=(), geolocation=(self)");
    if (isProd) {
      res.setHeader("Content-Security-Policy", CSP);
      res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
    }
    if (req.path.startsWith("/api")) {
      res.setHeader("X-Robots-Tag", "noindex, nofollow");
      // Public read-only data may be embedded elsewhere; writes stay same-origin (no CORS headers).
      if (req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS") {
        res.setHeader("Access-Control-Allow-Origin", "*");
        res.setHeader("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS");
        res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
      } else {
        res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
      }
    } else {
      res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    }
    next();
  };
}

/** Only absolute http(s) links reach the browser; anything else (javascript:, data:, junk) becomes null. */
export function safeHttpUrl(u) {
  if (typeof u !== "string" || !u || u.length > 2048) return null;
  try {
    const url = new URL(u.trim());
    if (url.username || url.password) return null;
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : null;
  } catch {
    return null;
  }
}

/** Constant-time string comparison for shared secrets. */
export function safeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

// ---- Outbound SSRF & DNS-rebinding guard -----------------------------------------------------------

const BLOCKED_HOST_SUFFIXES = [".localhost", ".local", ".internal", ".lan", ".home.arpa"];
const BLOCKED_HOSTS = new Set(["localhost", "metadata.google.internal", "metadata", "instance-data"]);
const dnsOkCache = new Map();
const DNS_CACHE_MS = 60_000;
const DNS_CACHE_MAX = 500;

/**
 * Validates that `rawUrl` is http(s) without credentials and resolves strictly to public IP addresses
 * (unless `allowPrivate` is true). Throws on unsafe targets to stop direct and 30x-redirect SSRF.
 */
export async function assertSafeUpstreamUrl(rawUrl, { allowPrivate = false, lookup = dns.lookup } = {}) {
  if (typeof rawUrl !== "string" || !rawUrl || rawUrl.length > 4096) throw new Error("nieprawidłowy URL źródła");
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error("nieprawidłowy URL źródła");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("niedozwolony protokół URL");
  if (url.username || url.password) throw new Error("poświadczenia w URL są zabronione");
  if (allowPrivate) return url;

  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!host) throw new Error("brak hosta w URL");
  if (BLOCKED_HOSTS.has(host) || BLOCKED_HOST_SUFFIXES.some((sfx) => host.endsWith(sfx))) {
    throw new Error(`zablokowany host wewnętrzny (${host})`);
  }
  if (net.isIP(host) !== 0) {
    if (isPrivateIp(host)) throw new Error(`zablokowany prywatny adres IP (${host})`);
    return url;
  }

  const now = Date.now();
  const cached = dnsOkCache.get(host);
  if (cached && now - cached < DNS_CACHE_MS) return url;

  const records = await lookup(host, { all: true, verbatim: true });
  if (!Array.isArray(records) || records.length === 0) throw new Error(`brak rekordów DNS (${host})`);
  for (const r of records) {
    if (isPrivateIp(r.address)) throw new Error(`host ${host} wskazuje na prywatny adres IP`);
  }
  dnsOkCache.set(host, now);
  if (dnsOkCache.size > DNS_CACHE_MAX) {
    const oldest = dnsOkCache.keys().next().value;
    if (oldest !== undefined) dnsOkCache.delete(oldest);
  }
  return url;
}

// ---- LAN / Archive DNS-rebinding guard & WebSocket Origin check ------------------------------------

function stripPort(hostHeader) {
  const h = String(hostHeader || "").trim().toLowerCase();
  if (!h) return "";
  if (h.startsWith("[")) {
    const end = h.indexOf("]");
    return end > 0 ? h.slice(1, end) : "";
  }
  return h.replace(/:\d+$/, "");
}

/**
 * Only loopback, private IP literals, `localhost` or local mDNS/LAN suffixes (`.lan`, `.local`, `.home.arpa`)
 * are valid `Host` headers for LAN-only endpoints — blocks DNS-rebinding attacks from public domains.
 */
export function isAllowedLanHost(hostHeader) {
  const host = stripPort(hostHeader);
  if (!host) return false;
  if (host === "localhost" || host.endsWith(".lan") || host.endsWith(".local") || host.endsWith(".home.arpa")) return true;
  if (net.isIP(host) !== 0) return isLanSocketIp(host);
  return false;
}

const PROXY_HEADERS = [
  "cf-connecting-ip",
  "cf-ray",
  "cdn-loop",
  "x-forwarded-for",
  "x-forwarded-host",
  "x-forwarded-proto",
  "x-real-ip",
  "forwarded",
];

/**
 * Guard for LAN-only endpoints (`/api/archive*`, `/api/metrics`):
 * - refuses any request carrying proxy/Cloudflare headers,
 * - requires a private/loopback TCP peer AND an allowed local `Host` header (anti-DNS-rebinding),
 * - verifies `ZORYA_ARCHIVE_TOKEN` via `Authorization: Bearer` (query `?token=` disabled in production).
 */
export function isArchiveRequestAllowed(
  req,
  {
    token = String(process.env.ZORYA_ARCHIVE_TOKEN || "").trim(),
    requireToken = process.env.ZORYA_REQUIRE_ARCHIVE_TOKEN === "1",
    isProd = process.env.NODE_ENV === "production",
  } = {}
) {
  const h = req?.headers || {};
  for (const k of PROXY_HEADERS) if (h[k]) return false;
  if (!isAllowedLanHost(h.host)) return false;
  if (!isLanSocketIp(req?.socket?.remoteAddress)) return false;
  if (requireToken && !token) return false;
  if (!token) return true;
  const auth = String(h.authorization || "");
  const given = auth.startsWith("Bearer ") ? auth.slice(7).trim() : !isProd ? String(req?.query?.token || "") : "";
  return given.length > 0 && safeEqual(given, token);
}

/** Validates WebSocket `Origin` in production so external websites cannot exhaust `WS_MAX_CLIENTS`. */
export function isAllowedWsOrigin(originHeader, hostHeader, { isProd = process.env.NODE_ENV === "production" } = {}) {
  if (!originHeader) return true;
  let originHost;
  try {
    originHost = stripPort(new URL(String(originHeader)).host);
  } catch {
    return false;
  }
  if (!originHost) return false;
  if (!isProd) return true;
  const reqHost = stripPort(hostHeader);
  if (reqHost && originHost === reqHost) return true;
  if (originHost === "zorya.website" || originHost.endsWith(".zorya.website")) return true;
  return isAllowedLanHost(originHost);
}

// ---- Stateless HMAC SHA-256 Proof-of-Work for anonymous writes -------------------------------------

const POW_SECRET = crypto.randomBytes(32);
const POW_TTL_MS = 10 * 60_000;
const POW_SPENT_MAX = 20_000;
const powSpent = new Map(); // challenge -> expiresAt

export function leadingZeroBits(buf) {
  let bits = 0;
  for (const byte of buf) {
    if (byte === 0) {
      bits += 8;
      continue;
    }
    bits += Math.clz32(byte) - 24;
    break;
  }
  return bits;
}

function signChallenge(payload, secret = POW_SECRET) {
  return crypto.createHmac("sha256", secret).update(payload).digest("base64url");
}

export function issuePowChallenge({ bits = 15, now = Date.now(), secret = POW_SECRET } = {}) {
  const difficulty = Math.max(0, Math.min(24, Math.trunc(Number(bits) || 0)));
  const nonce = crypto.randomBytes(12).toString("base64url");
  const base = `${now}.${difficulty}.${nonce}`;
  const sig = signChallenge(base, secret);
  return {
    challenge: `${base}.${sig}`,
    bits: difficulty,
    expires_at: new Date(now + POW_TTL_MS).toISOString(),
  };
}

/** Pure SHA-256 solver (for tests and CLI clients; browsers solve with WebCrypto). */
export function solvePow(challenge, bits) {
  if (!bits || bits <= 0) return "0";
  for (let i = 0; ; i++) {
    const n = i.toString(36);
    const digest = crypto.createHash("sha256").update(`${challenge}:${n}`).digest();
    if (leadingZeroBits(digest) >= bits) return n;
  }
}

export function verifyPowSolution({ challenge, nonce, minBits = 15, now = Date.now(), secret = POW_SECRET } = {}) {
  const reqBits = Math.max(0, Math.min(24, Math.trunc(Number(minBits) || 0)));
  if (reqBits === 0) return true;
  if (typeof challenge !== "string" || typeof nonce !== "string" || !challenge || !nonce || nonce.length > 32) {
    return false;
  }
  const parts = challenge.split(".");
  if (parts.length !== 4) return false;
  const [tsStr, bitsStr, rand, sig] = parts;
  const ts = Number(tsStr);
  const bits = Number(bitsStr);
  if (!Number.isFinite(ts) || !Number.isFinite(bits) || bits < reqBits) return false;
  if (now < ts - 30_000 || now - ts > POW_TTL_MS) return false;
  const expected = signChallenge(`${tsStr}.${bitsStr}.${rand}`, secret);
  if (!safeEqual(sig, expected)) return false;

  // Sweep expired spent challenges periodically
  if (powSpent.size >= POW_SPENT_MAX) {
    for (const [k, exp] of powSpent) if (exp <= now) powSpent.delete(k);
    if (powSpent.size >= POW_SPENT_MAX) {
      const oldest = powSpent.keys().next().value;
      if (oldest !== undefined) powSpent.delete(oldest);
    }
  }
  if (powSpent.has(challenge)) return false;

  const digest = crypto.createHash("sha256").update(`${challenge}:${nonce}`).digest();
  if (leadingZeroBits(digest) < reqBits) return false;

  powSpent.set(challenge, ts + POW_TTL_MS);
  return true;
}
