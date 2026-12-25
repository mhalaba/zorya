// Run: node --test server/ops.test.mjs   (temp data dir; nothing is sent)
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.ZORYA_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "zorya-ops-"));
process.env.ZORYA_OPS_KEY = "0123456789abcdef0123";
const { collectChecks, OpsMonitor, opsAllowed, opsMessages, opsStatus, opsSubscribe, opsUnsubscribe, probe, RECOVER_MS } = await import("./ops.mjs");

const MIN = 60_000;
const NOW = Date.parse("2026-12-24T12:00:00Z");
const bad = (id, extra = {}) => ({ id, name: id.toUpperCase(), ok: false, error: "HTTP 429", critical: false, grace: 30 * MIN, ...extra });
const good = (id, extra = {}) => ({ ...bad(id, extra), ok: true, error: null });

test("one alert per outage: after the grace period, repeated only until it is delivered", () => {
  const m = new OpsMonitor();
  assert.equal(m.update([bad("adsb")], NOW).down.length, 0);
  assert.equal(m.update([bad("adsb")], NOW + 29 * MIN).down.length, 0);
  const due = m.update([bad("adsb")], NOW + 30 * MIN);
  assert.equal(due.down.length, 1);
  assert.equal(due.down[0].badSince, NOW);
  assert.equal(m.update([bad("adsb")], NOW + 31 * MIN).down.length, 1, "not delivered yet (e.g. no internet): still due");
  m.delivered(due);
  assert.equal(m.update([bad("adsb")], NOW + 5 * 60 * MIN).down.length, 0);
});

test("a source that keeps dropping out alerts; a short blip does not; recovery needs 10 good minutes", () => {
  const m = new OpsMonitor();
  m.update([bad("a")], NOW);
  m.update([good("a")], NOW + 5 * MIN);
  m.update([good("a")], NOW + 5 * MIN + RECOVER_MS);
  assert.equal(m.update([bad("a")], NOW + 40 * MIN).down.length, 0, "the blip was forgotten");

  const flap = new OpsMonitor();
  flap.update([bad("a")], NOW);
  flap.update([good("a")], NOW + 14 * MIN);
  const d2 = flap.update([bad("a")], NOW + 30 * MIN);
  assert.equal(d2.down.length, 1);
  flap.delivered(d2);
  assert.equal(flap.update([good("a")], NOW + 31 * MIN).up.length, 0);
  const up = flap.update([good("a")], NOW + 41 * MIN);
  assert.equal(up.up.length, 1);
  flap.delivered(up);
  assert.equal(flap.update([good("a")], NOW + 42 * MIN).up.length, 0);
});

test("quiet hours hold minor outages until morning and drop those that healed; critical ones pass", () => {
  const m = new OpsMonitor();
  const crit = { critical: true, grace: 15 * MIN };
  const night = [bad("enea"), bad("tauron"), bad("rcb", crit)];
  m.update(night, NOW, true);
  const due = m.update(night, NOW + 60 * MIN, true);
  assert.deepEqual(due.down.map((d) => d.id), ["rcb"]);
  m.delivered(due);
  const healed = [good("enea"), bad("tauron"), bad("rcb", crit)];
  m.update(healed, NOW + 70 * MIN, true);
  m.update(healed, NOW + 80 * MIN, true);
  assert.deepEqual(m.update(healed, NOW + 90 * MIN, false).down.map((d) => d.id), ["tauron"]);
});

test("a restart keeps outages; a feed that was switched off is dropped", () => {
  const m = new OpsMonitor();
  m.update([bad("a"), bad("b")], NOW);
  m.delivered(m.update([bad("a"), bad("b")], NOW + 30 * MIN));
  const again = new OpsMonitor(JSON.parse(JSON.stringify(m)));
  assert.equal(again.update([bad("a")], NOW + 40 * MIN).down.length, 0);
  assert.deepEqual(Object.keys(again.toJSON()), ["a"]);
  assert.deepEqual(new OpsMonitor("broken").toJSON(), {});
});

test("collectChecks: silent failures count, disabled feeds do not", () => {
  const src = (id, x = {}) => ({ id, ok: true, records: 3, diode: "ok", message: "", ...x });
  const checks = collectChecks(
    {
      state: { generated_at: new Date(NOW - MIN).toISOString(), sources: [src("neptun", { records: 0 }), src("adsb", { records: 0 }), src("rcb", { ok: false, message: "HTTP 500" }), src("pazp", { diode: "off" })] },
      tracker: { own_enabled: true, ok: true, uptime_s: 90_000, storage: { ok: true, events_24h: 0 }, channels: [] },
      local: { sources: [{ id: "rso", ok: false }, { id: "pge", name: "PGE", ok: false, error: "timeout" }] },
      notam: { enabled: false, ok: false },
      metar: { ok: false, error: "wyłączone" },
      pse: { enabled: true, ok: true },
      env: { enabled: true, radiation: { enabled: false, ok: false }, air: { enabled: true, ok: false, error: "x" } },
    },
    NOW
  );
  const by = Object.fromEntries(checks.map((c) => [c.id, c]));
  assert.equal(by.neptun.ok, true, "a quiet night over Ukraine is not an outage");
  assert.match(by.adsb.error, /0 samolotów/);
  assert.equal(by.rcb.critical, true);
  assert.match(by.uatracker.error, /0 zdarzeń/);
  assert.equal(by["local:pge"].grace, 75 * MIN);
  assert.equal(by["env:air"].grace, 45 * MIN);
  for (const id of ["pazp", "notam", "metar", "env:radiation", "local:rso"]) assert.equal(by[id], undefined, id);
  assert.equal(collectChecks({ state: { generated_at: new Date(NOW - 6 * MIN).toISOString() } }, NOW)[0].ok, false, "frozen engine");
});

test("probe catches a frozen answer that is still HTTP 200", async () => {
  const at = (ms) => async () => JSON.stringify({ generated_at: new Date(NOW - ms).toISOString() });
  assert.equal((await probe("p", "P", "u", { now: NOW, get: at(2 * MIN) })).ok, true);
  assert.match((await probe("p", "P", "u", { now: NOW, get: at(6 * 24 * 60 * MIN) })).error, /sprzed 6 dni/);
  assert.equal((await probe("p", "P", "u", { now: NOW, get: async () => "<html>" })).ok, false);
  assert.equal((await probe("p", "P", "u", { now: NOW, get: async () => "{}" })).error, "odpowiedź bez daty");
});

test("opsMessages groups outages into one notification", () => {
  const item = (name, x = {}) => ({ id: name, name, error: "HTTP 429", critical: false, badSince: NOW, goodSince: NOW + 95 * MIN, ...x });
  const [one] = opsMessages({ down: [item("ADS-B")], up: [] });
  assert.equal(one.title, "Zorya · awaria: ADS-B");
  assert.match(one.body, /24\.12.*13:00.*HTTP 429/);
  const [many, up] = opsMessages({ down: [item("A"), item("B", { critical: true })], up: [item("C")] });
  assert.equal(many.title, "Zorya · nie działa 2 źródła");
  assert.equal(many.urgent, true);
  assert.equal(up.body, "Przerwa trwała 1 h 35 min.");
  assert.match(opsMessages({ down: Array.from({ length: 7 }, (_, i) => item(`S${i}`)), up: [] })[0].title, /7 źródeł/);
});

test("operator access needs the exact key; devices are validated and removable", () => {
  const req = (authorization) => ({ headers: { authorization } });
  assert.equal(opsAllowed(req("Bearer 0123456789abcdef0123")), true);
  for (const a of [undefined, "", "Bearer ", "Bearer 0123456789abcdef012", "0123456789abcdef0123"]) assert.equal(opsAllowed(req(a)), false);
  const sub = { endpoint: "https://fcm.googleapis.com/fcm/send/abc", keys: { p256dh: "B".repeat(87), auth: "A".repeat(22) } };
  opsSubscribe(sub);
  opsSubscribe(sub);
  assert.deepEqual([opsStatus(sub.endpoint).devices, opsStatus(sub.endpoint).this_device, opsStatus("").this_device], [1, true, false]);
  assert.throws(() => opsSubscribe({ ...sub, endpoint: "https://10.0.0.1/x" }));
  opsUnsubscribe(sub.endpoint);
  assert.equal(opsStatus("").devices, 0);
});
