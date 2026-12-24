import test from "node:test";
import assert from "node:assert/strict";
import { gScale, parseCert, parseKp } from "./context.mjs";

const NOW = Date.parse("2026-12-24T10:45:00Z");
const row = (time_tag, kp, observed = "predicted") => ({ time_tag, kp, observed, noaa_scale: null });

test("parseKp takes the running 3 h slot and the highest value of the next 24 h", () => {
  const d = parseKp(
    [row("2026-12-24T06:00:00", 2.0, "observed"), row("2026-12-24T09:00:00", 4.33, "estimated"), row("2026-12-24T18:00:00", 4.67), row("2026-12-25T12:00:00", 8.0)],
    NOW
  );
  assert.equal(d.kp, 4.33);
  assert.equal(d.status, "normal");
  assert.equal(d.next_kp, 4.67, "a slot more than 24 h away does not count");
  assert.equal(d.next_g, 1);
  assert.match(d.label_pl, /Kp 4,3/);
});

test("parseKp reports a storm by the NOAA G scale and refuses stale or broken data", () => {
  const storm = parseKp([row("2026-12-24T09:00:00", 7.33, "observed")], NOW);
  assert.equal(storm.g, 3);
  assert.equal(storm.status, "alert");
  assert.equal(parseKp([row("2026-12-23T09:00:00", 3)], NOW), null);
  assert.equal(parseKp([row("2026-12-24T09:00:00", null)], NOW), null, "a missing value is not Kp 0");
  assert.equal(parseKp({ error: "x" }, NOW), null);
  assert.deepEqual([4.9, 5, 6, 7, 8, 9].map(gScale), [0, 1, 2, 3, 4, 5]);
});

test("parseCert keeps recent posts, drops CVE notices, old posts and foreign links", () => {
  const item = (t, link, date, cats) =>
    `<item><title>${t}</title><link>${link}</link><pubDate>${date}</pubDate>${cats.map((c) => `<category>${c}</category>`).join("")}</item>`;
  const xml = `<?xml version="1.0"?><rss version="2.0"><channel>${[
    item("Podatności w X", "https://cert.pl/posts/2026/12/CVE-1/", "Wed, 23 Dec 2026 11:55:00 +0100", ["CVE", "ostrzeżenie"]),
    item("Fałszywe SMS-y", "https://cert.pl/posts/2026/12/sms/", "Mon, 14 Dec 2026 10:00:00 +0100", ["News", "ostrzeżenie"]),
    item("Nowszy wpis", "https://cert.pl/posts/2026/12/nowy/", "Wed, 16 Dec 2026 10:00:00 +0100", ["News"]),
    item("Stary wpis", "https://cert.pl/posts/2026/09/stary/", "Sat, 05 Sep 2026 10:00:00 +0200", ["News"]),
    item("Obcy link", "https://cert.pl.evil.example/x", "Wed, 16 Dec 2026 10:00:00 +0100", ["News"]),
  ].join("")}</channel></rss>`;
  assert.deepEqual(parseCert(xml, NOW).map((p) => p.title), ["Nowszy wpis", "Fałszywe SMS-y"]);
  assert.throws(() => parseCert("<html>not found</html>", NOW));
});
