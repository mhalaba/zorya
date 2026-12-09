// Run: node --test server/push.test.mjs   (temp data dir; nothing is sent)
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { warsawToUtc } from "./util.mjs";

process.env.ZORYA_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "zorya-push-"));
const { CLEAR_HOLD_MS, buildPushJobs, isQuietNow, upsertPushSub } = await import("./push.mjs");

const sub = {
  endpoint: "https://fcm.googleapis.com/fcm/send/abc",
  keys: { p256dh: "B".repeat(87), auth: "A".repeat(22) },
};

test("places: voivodeship slugs keep their meaning, gminy are validated and get their powiat", () => {
  const out = upsertPushSub({
    subscription: sub,
    places: [
      { voivodeship: "lubelskie", name: "dom", notifyWatch: true, notifyPriority: true },
      { gmina: "0619072", name: "", notifyWatch: true, notifyPriority: true },
      { gmina: "9999999" }, // unknown gmina: dropped
      { voivodeship: "2401011" }, // TERYT where a slug belongs: dropped (old client bug)
    ],
    quiet: { enabled: true, from: "22:00", to: "06:00" },
    notifyClear: true,
  });
  assert.equal(out.watching, 2);
  const saved = JSON.parse(fs.readFileSync(path.join(process.env.ZORYA_DATA_DIR, "push-subs.json"), "utf8"));
  const [v, g] = saved[0].places;
  assert.equal(v.voivodeship, "lubelskie");
  assert.deepEqual([g.gmina, g.powiat, g.voivodeship, g.name], ["0619072", "0619", "lubelskie", "Wola Uhruska"]);
  assert.deepEqual(saved[0].quiet, { enabled: true, from: "22:00", to: "06:00" });
});

test("quiet hours suppress UWAGA at night in Warsaw time, let PRIORYTET break through, and emit ODWOŁANIE after 15 min calm", () => {
  const night = warsawToUtc(2026, 10, 12, 2, 30); // 02:30 Warsaw (inside 22:00-06:00)
  const day = warsawToUtc(2026, 10, 12, 11, 0); // 11:00 Warsaw
  assert.equal(isQuietNow({ enabled: true, from: "22:00", to: "06:00" }, night), true);
  assert.equal(isQuietNow({ enabled: true, from: "22:00", to: "06:00" }, day), false);
  assert.equal(isQuietNow({ enabled: false, from: "22:00", to: "06:00" }, night), false);

  const mockSubs = [
    {
      subscription: sub,
      places: [{ gmina: "0619072", powiat: "0619", voivodeship: "lubelskie", name: "Wola Uhruska", notifyWatch: true, notifyPriority: true }],
      lang: "pl",
      quiet: { enabled: true, from: "22:00", to: "06:00" },
      notifyClear: true,
      last: {},
      active: {},
    },
  ];

  const watchState = {
    voivodeships: [{ id: "lubelskie", name: "lubelskie", nameEn: "Lublin", level: "watch", points: 2.3, whyPl: "Shahed" }],
    powiaty: { why: ["Shahed {km} km"], list: [["0619", "w", 2.3, 0, 55]] },
  };
  // At 02:30 during quiet hours, `watch` is suppressed:
  assert.equal(buildPushJobs(watchState, night, mockSubs).jobs.length, 0);

  // Escalation to `priority` at 02:32 breaks through quiet hours!
  const prioState = {
    voivodeships: [{ id: "lubelskie", name: "lubelskie", nameEn: "Lublin", level: "priority", points: 4.6, whyPl: "Shahed blisko" }],
    powiaty: { why: ["Shahed {km} km"], list: [["0619", "p", 4.6, 0, 18]] },
  };
  const prioJobs = buildPushJobs(prioState, night + 120_000, mockSubs).jobs;
  assert.equal(prioJobs.length, 1);
  assert.equal(prioJobs[0].level, "priority");
  assert.match(prioJobs[0].payload, /PRIORYTET/);

  // Drops to calm at t = night + 10 min: first calm tick starts the 15-min hold timer (no premature all-clear yet):
  const calmState = {
    voivodeships: [{ id: "lubelskie", name: "lubelskie", nameEn: "Lublin", level: "info", points: 0 }],
    powiaty: { why: [], list: [] },
  };
  const tCalm0 = night + 10 * 60_000;
  assert.equal(buildPushJobs(calmState, tCalm0, mockSubs).jobs.length, 0);
  // 5 minutes later (< 15 min): still holding
  assert.equal(buildPushJobs(calmState, tCalm0 + 5 * 60_000, mockSubs).jobs.length, 0);
  // After CLEAR_HOLD_MS (15 min) of continuous calm: emits one ODWOŁANIE push!
  const clearJobs = buildPushJobs(calmState, tCalm0 + CLEAR_HOLD_MS + 1000, mockSubs).jobs;
  assert.equal(clearJobs.length, 1);
  assert.equal(clearJobs[0].level, "clear");
  assert.match(clearJobs[0].payload, /ODWOŁANIE/);
  // Subsequent calm ticks do not repeat ODWOŁANIE:
  assert.equal(buildPushJobs(calmState, tCalm0 + CLEAR_HOLD_MS + 60_000, mockSubs).jobs.length, 0);
});
