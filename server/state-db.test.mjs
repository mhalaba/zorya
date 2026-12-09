import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  SourceWatchdog,
  backupStateDb,
  closeStateDb,
  loadLiveReportsFromDb,
  loadPushSubsFromDb,
  loadSnapshot,
  migrateLegacyPushSubs,
  openStateDb,
  runtimeMetrics,
  saveLiveReportToDb,
  savePushSubToDb,
  saveSnapshot,
  updatePushSubRuntimeInDb,
  withdrawLiveReportInDb,
} from "./state-db.mjs";

test("state-db: push_subs migration, LRU eviction, live_reports, history snapshots & backup", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zorya-state-"));
  const dbFile = path.join(dir, "state.sqlite");
  const legacyJson = path.join(dir, "push-subs.json");
  try {
    fs.writeFileSync(
      legacyJson,
      JSON.stringify([
        {
          subscription: { endpoint: "https://fcm.googleapis.com/fcm/send/a", keys: { p256dh: "k1", auth: "a1" } },
          places: [{ voivodeship: "lubelskie", notifyPriority: true }],
          lang: "pl",
          last: { "lubelskie:priority": 1000 },
        },
      ])
    );
    openStateDb(dbFile);
    assert.equal(migrateLegacyPushSubs(legacyJson, 2000), 1);
    assert.equal(migrateLegacyPushSubs(legacyJson, 2001), 0); // idempotent once non-empty

    let subs = loadPushSubsFromDb();
    assert.equal(subs.length, 1);
    assert.equal(subs[0].subscription.endpoint, "https://fcm.googleapis.com/fcm/send/a");

    // LRU cap eviction when maxSubs = 2:
    savePushSubToDb(
      {
        subscription: { endpoint: "https://fcm.googleapis.com/fcm/send/b", keys: { p256dh: "k2", auth: "a2" } },
        places: [{ gmina: "0663011" }],
        lang: "pl",
        quiet: { enabled: true, from: "22:00", to: "06:00" },
        notifyClear: true,
        last: {},
        active: {},
      },
      2,
      3000
    );
    savePushSubToDb(
      {
        subscription: { endpoint: "https://fcm.googleapis.com/fcm/send/c", keys: { p256dh: "k3", auth: "a3" } },
        places: [{ voivodeship: "mazowieckie" }],
        lang: "en",
        last: {},
        active: {},
      },
      2,
      4000
    );
    subs = loadPushSubsFromDb();
    assert.equal(subs.length, 2);
    assert.deepEqual(
      subs.map((s) => s.subscription.endpoint),
      ["https://fcm.googleapis.com/fcm/send/b", "https://fcm.googleapis.com/fcm/send/c"]
    );
    assert.deepEqual(subs[0].quiet, { enabled: true, from: "22:00", to: "06:00" });

    subs[0].last = { "p:0663:priority": 5555 };
    subs[0].active = { "p:0663": { level: "priority", since: 5555 } };
    updatePushSubRuntimeInDb([subs[0]]);
    assert.deepEqual(loadPushSubsFromDb()[0].active, { "p:0663": { level: "priority", since: 5555 } });

    // Live reports survive reopen & support withdrawal:
    const now = Date.now();
    saveLiveReportToDb({
      id: "r-test-1",
      kind: "huk",
      observed_at: new Date(now).toISOString(),
      location: { lat: 51.25, lon: 22.57, rounded_m: 500 },
      note: "głośny huk na wschodzie",
      area_id: "lubelskie",
      state: "sent",
      received_at: now,
      withdraw_until: new Date(now + 600_000).toISOString(),
    });
    assert.equal(loadLiveReportsFromDb(now - 10_000).length, 1);
    withdrawLiveReportInDb("r-test-1");
    assert.equal(loadLiveReportsFromDb(now - 10_000)[0].state, "withdrawn");

    // Rolling history snapshot & hot backup:
    saveSnapshot("history_bundle", { hours: 12, n: 720, voivodeships: { lubelskie: [0, 1] } }, now);
    assert.equal(loadSnapshot("history_bundle", 3600_000, now).n, 720);
    assert.equal(backupStateDb(path.join(dir, "backup.sqlite")), true);
    assert.equal(fs.existsSync(path.join(dir, "backup.sqlite")), true);

    const m = runtimeMetrics({ wsClients: 7 });
    assert.equal(m.ws_clients, 7);
    assert.equal(m.state_db.open, true);
  } finally {
    closeStateDb();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("SourceWatchdog detects silent zero-records parser degradation", () => {
  const wd = new SourceWatchdog();
  // Normal poll with 120 outages:
  let s = wd.record("pge", { name: "PGE", ok: true, records: 120, expectNonEmpty: true });
  assert.equal(s.degraded, false);
  // First transient 0 is not degraded yet (threshold=2):
  s = wd.record("pge", { name: "PGE", ok: true, records: 0, expectNonEmpty: true });
  assert.equal(s.degraded, false);
  // Second consecutive 0 while HTTP 200 OK → flagged degraded!
  s = wd.record("pge", { name: "PGE", ok: true, records: 0, expectNonEmpty: true });
  assert.equal(s.degraded, true);
  assert.match(s.degraded_reason, /0 rekordów/);
  // Recovery clears degraded:
  s = wd.record("pge", { name: "PGE", ok: true, records: 45, expectNonEmpty: true });
  assert.equal(s.degraded, false);
});
