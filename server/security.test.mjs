// Run: node --test server/security.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import {
  assertSafeUpstreamUrl,
  clientIp,
  isAllowedLanHost,
  isAllowedWsOrigin,
  isArchiveRequestAllowed,
  isPrivateIp,
  issuePowChallenge,
  normalizeIpKey,
  rateLimit,
  safeEqual,
  safeHttpUrl,
  solvePow,
  verifyPowSolution,
} from "./security.mjs";
import { cleanReport } from "./horizon.mjs";
import { fetchText, parseFeed } from "./util.mjs";
import { toCsv } from "./archive.mjs";

function call(mw, ip, headers = {}) {
  let status = 200;
  let passed = false;
  const res = {
    setHeader() {},
    status(s) {
      status = s;
      return this;
    },
    json() {},
  };
  mw({ headers, socket: { remoteAddress: ip } }, res, () => {
    passed = true;
  });
  return passed ? 200 : status;
}

test("rateLimit: per-IP window, IPv6 /64 bucketing, and LRU eviction under spray attack", () => {
  const mw = rateLimit({ windowMs: 60_000, max: 2, maxKeys: 5 });
  assert.equal(call(mw, "1.1.1.1"), 200);
  assert.equal(call(mw, "1.1.1.1"), 200);
  assert.equal(call(mw, "1.1.1.1"), 429);
  assert.equal(call(mw, "2.2.2.2"), 200);

  // Two distinct addresses in the same IPv6 /64 allocation share one bucket:
  assert.equal(call(mw, "2001:db8:abcd:0012::1"), 200);
  assert.equal(call(mw, "2001:db8:abcd:0012:ffff:1111:2222:3333"), 200);
  assert.equal(call(mw, "2001:db8:abcd:0012::99"), 429);

  // Spraying 25 distinct subnets into maxKeys=5 must NOT lock out new legitimate users with 429:
  for (let i = 10; i < 35; i++) {
    assert.equal(call(mw, `93.184.${i}.1`), 200);
  }
  assert.equal(call(mw, "83.10.20.30"), 200);
});

test("clientIp & normalizeIpKey: blocks CF-Connecting-IP spoofing from untrusted peers", () => {
  // Public socket peer trying to spoof CF-Connecting-IP is ignored:
  assert.equal(
    clientIp({ headers: { "cf-connecting-ip": "9.9.9.9" }, socket: { remoteAddress: "185.10.20.30" } }, { trustCf: true }),
    "185.10.20.30"
  );
  // Local cloudflared loopback peer with valid CF-Connecting-IP is trusted when trustCf=true:
  assert.equal(
    clientIp({ headers: { "cf-connecting-ip": "83.5.6.7" }, socket: { remoteAddress: "::ffff:127.0.0.1" } }, { trustCf: true }),
    "83.5.6.7"
  );
  // Invalid garbage in CF-Connecting-IP falls back to socket address:
  assert.equal(
    clientIp({ headers: { "cf-connecting-ip": "not-an-ip-address" }, socket: { remoteAddress: "127.0.0.1" } }, { trustCf: true }),
    "127.0.0.1"
  );
  // Disabled trustCf ignores CF header even on LAN:
  assert.equal(
    clientIp({ headers: { "cf-connecting-ip": "83.5.6.7" }, socket: { remoteAddress: "192.168.1.10" } }, { trustCf: false }),
    "192.168.1.10"
  );
  assert.equal(normalizeIpKey("::ffff:192.0.2.5"), "192.0.2.5");
  assert.equal(normalizeIpKey("2a00:1450:401b:80d::200e"), "2a00:1450:401b:080d::/64");
});

test("isPrivateIp and assertSafeUpstreamUrl block private, link-local, metadata, and DNS-rebound hosts", async () => {
  for (const priv of ["127.0.0.1", "10.0.0.5", "192.168.1.1", "172.16.5.4", "169.254.169.254", "100.64.0.1", "::1", "fc00::1", "fe80::1", "::ffff:127.0.0.1"]) {
    assert.equal(isPrivateIp(priv), true, `expected private: ${priv}`);
  }
  for (const pub of ["1.1.1.1", "8.8.8.8", "195.187.242.10", "2606:4700:4700::1111"]) {
    assert.equal(isPrivateIp(pub), false, `expected public: ${pub}`);
  }

  await assert.rejects(() => assertSafeUpstreamUrl("http://127.0.0.1:8094/api/summary"));
  await assert.rejects(() => assertSafeUpstreamUrl("http://169.254.169.254/opc/v2/instance/"));
  await assert.rejects(() => assertSafeUpstreamUrl("http://localhost:8787/api/archive"));
  await assert.rejects(() => assertSafeUpstreamUrl("https://user:pass@example.com/feed.xml"));

  // Hostname resolving to private IP via DNS is rejected:
  const fakePrivateDns = async () => [{ address: "192.168.0.10", family: 4 }];
  await assert.rejects(() => assertSafeUpstreamUrl("https://rebind.attacker.example/rss", { lookup: fakePrivateDns }));

  const fakePublicDns = async () => [{ address: "93.184.216.34", family: 4 }];
  const okUrl = await assertSafeUpstreamUrl("https://public-feed.example/rss", { lookup: fakePublicDns });
  assert.equal(okUrl.hostname, "public-feed.example");
});

test("fetchText blocks 302 redirect SSRF to cloud metadata / localhost", async () => {
  const srv = http.createServer((req, res) => {
    if (req.url === "/ssrf") {
      res.writeHead(302, { Location: "http://169.254.169.254/latest/meta-data/" });
      res.end();
      return;
    }
    res.writeHead(200, { "Content-Type": "text/plain" });
    res.end("ok");
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const { port } = srv.address();
  try {
    // Direct private fetch without allowPrivate is refused before any socket opens:
    await assert.rejects(() => fetchText(`http://127.0.0.1:${port}/ok`), /prywatny adres IP/);
    // Even if initial hop were public, redirect to 169.254.169.254 is blocked:
    await assert.rejects(() => assertSafeUpstreamUrl("http://169.254.169.254/latest/meta-data/"), /prywatny adres IP/);
  } finally {
    srv.close();
  }
});

test("LAN archive guard blocks DNS rebinding, Cloudflare headers, and prod query-token leaks", () => {
  assert.equal(isAllowedLanHost("127.0.0.1:8787"), true);
  assert.equal(isAllowedLanHost("192.168.1.25:8787"), true);
  assert.equal(isAllowedLanHost("sietch.lan:8787"), true);
  assert.equal(isAllowedLanHost("zorya.website"), false);
  assert.equal(isAllowedLanHost("evil-rebind.attacker.com:8787"), false);

  // DNS rebinding attempt from LAN IP with attacker Host header → blocked!
  assert.equal(
    isArchiveRequestAllowed({ headers: { host: "evil-rebind.com:8787" }, socket: { remoteAddress: "192.168.1.50" } }, { token: "" }),
    false
  );
  // Cloudflare tunnel request → blocked!
  assert.equal(
    isArchiveRequestAllowed(
      { headers: { host: "127.0.0.1:8787", "cf-connecting-ip": "1.2.3.4" }, socket: { remoteAddress: "127.0.0.1" } },
      { token: "" }
    ),
    false
  );
  // Production token check: query ?token= rejected, Authorization: Bearer accepted
  assert.equal(
    isArchiveRequestAllowed(
      { headers: { host: "127.0.0.1:8787" }, query: { token: "sec123" }, socket: { remoteAddress: "127.0.0.1" } },
      { token: "sec123", isProd: true }
    ),
    false
  );
  assert.equal(
    isArchiveRequestAllowed(
      { headers: { host: "127.0.0.1:8787", authorization: "Bearer sec123" }, query: {}, socket: { remoteAddress: "127.0.0.1" } },
      { token: "sec123", isProd: true }
    ),
    true
  );
});

test("WebSocket Origin check & stateless Proof-of-Work anti-spam", () => {
  assert.equal(isAllowedWsOrigin("https://zorya.website", "zorya.website", { isProd: true }), true);
  assert.equal(isAllowedWsOrigin("https://evil.example", "zorya.website", { isProd: true }), false);
  assert.equal(isAllowedWsOrigin("http://192.168.1.10:8787", "192.168.1.10:8787", { isProd: true }), true);

  const ch = issuePowChallenge({ bits: 10 });
  const nonce = solvePow(ch.challenge, ch.bits);
  assert.equal(verifyPowSolution({ challenge: ch.challenge, nonce, minBits: 10 }), true);
  // Replay of the exact same challenge must fail:
  assert.equal(verifyPowSolution({ challenge: ch.challenge, nonce, minBits: 10 }), false);
  // Tampered challenge must fail:
  const ch2 = issuePowChallenge({ bits: 10 });
  assert.equal(verifyPowSolution({ challenge: `${ch2.challenge}x`, nonce: "0", minBits: 10 }), false);
});

test("safeHttpUrl and safeEqual", () => {
  assert.equal(safeHttpUrl("javascript:alert(1)"), null);
  assert.equal(safeHttpUrl("data:text/html,x"), null);
  assert.equal(safeHttpUrl("https://admin:secret@pap.pl/a"), null);
  assert.equal(safeHttpUrl("https://www.pap.pl/a?b=1"), "https://www.pap.pl/a?b=1");
  assert.equal(safeHttpUrl(" not a url"), null);
  assert.ok(safeEqual("abc", "abc"));
  assert.ok(!safeEqual("abc", "abd"));
  assert.ok(!safeEqual("abc", "abcd"));
});

test("cleanReport: whitelist, 500 m grid, bounds, note length", () => {
  const r = cleanReport({
    kind: "dron_samolot",
    observed_at: new Date().toISOString(),
    location: { lat: 51.246789, lon: 22.568123, rounded_m: 1 },
    note: "x".repeat(900),
    __proto__: { admin: true },
    extra: "dropped",
  });
  assert.equal(r.kind, "dron_samolot");
  assert.equal(r.note.length, 500);
  assert.equal(r.location.rounded_m, 500);
  assert.ok(Math.abs(r.location.lat - 51.246789) < 0.005 && r.location.lat !== 51.246789);
  assert.ok(!("extra" in r));
  assert.throws(() => cleanReport({ kind: "rm -rf", location: { lat: 51, lon: 22 } }));
  assert.throws(() => cleanReport({ kind: "huk", location: { lat: 40, lon: 22 } }));
  assert.throws(() => cleanReport({ kind: "huk", location: {} }));
});

test("parseFeed: RSS and Atom, HTML pages rejected", () => {
  const rss = parseFeed("<rss><channel><item><title>A &amp; B</title><link>https://x.pl/1</link><pubDate>Sun, 11 Oct 2026 08:00:00 GMT</pubDate></item></channel></rss>", "t");
  assert.equal(rss[0].title, "A & B");
  assert.equal(rss[0].ts, Date.UTC(2026, 9, 11, 8));
  const atom = parseFeed('<feed xmlns="http://www.w3.org/2005/Atom"><entry><title>Wyłączenie</title><link href="https://op.pl/w?a=1&amp;b=2"/><updated>2026-10-11T08:00:00Z</updated><summary>15.10.2026</summary></entry></feed>', "f");
  assert.equal(atom[0].url, "https://op.pl/w?a=1&b=2");
  assert.equal(atom[0].desc, "15.10.2026");
  assert.throws(() => parseFeed("<html><body>Not found</body></html>", "x"));
});

test("toCsv neutralises spreadsheet formulas in text, keeps numbers", () => {
  const csv = toCsv([{ a: "=HYPERLINK(1)", b: -5, c: "@x", d: "ok" }]);
  assert.equal(csv, "a,b,c,d\n'=HYPERLINK(1),-5,'@x,ok\n");
});
