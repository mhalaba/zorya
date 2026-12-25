import test from "node:test";
import assert from "node:assert/strict";
import { fetchAdsb } from "./ingest.mjs";
import { emptyHistory, sliceHistory, stampHistory, VOIV } from "./fusion.mjs";

const providers = [
  { name: "a", pl: "a/pl", mil: "a/mil" },
  { name: "b", pl: "b/pl", mil: "b/mil" },
];

test("fetchAdsb falls back to the next provider and lets a rate-limited one rest", async () => {
  const calls = [];
  const cooldown = new Map();
  const get = async (url) => {
    calls.push(url);
    if (url.startsWith("a/")) throw new Error("HTTP 429");
    return url === "b/pl" ? { aircraft: [{ hex: "1" }] } : { ac: [{ hex: "2" }] };
  };
  const opts = { get, wait: async () => undefined, providers, cooldown };
  const r = await fetchAdsb({ ...opts, now: 1000 });
  assert.equal(r.provider, "b");
  assert.deepEqual([r.pl.ac[0].hex, r.mil.ac[0].hex], ["1", "2"]);

  calls.length = 0;
  await fetchAdsb({ ...opts, now: 61_000 });
  assert.deepEqual(calls, ["b/pl", "b/mil"], "a is not asked again during its cooldown");

  calls.length = 0;
  await fetchAdsb({ ...opts, now: 1000 + 10 * 60_000 });
  assert.ok(calls.includes("a/pl"), "a is tried again after the cooldown");
});

test("fetchAdsb keeps a partial answer and fails when nobody answers", async () => {
  const wait = async () => undefined;
  const partial = await fetchAdsb({ get: async (u) => { if (u === "a/mil") throw new Error("HTTP 429"); return { ac: [] }; }, wait, providers, cooldown: new Map() });
  assert.equal(partial.provider, "a");
  assert.match(partial.partial, /a mil: HTTP 429/);
  const cooldown = new Map();
  await assert.rejects(fetchAdsb({ get: async () => { throw new Error("HTTP 429"); }, wait, providers, cooldown, now: 1 }), /HTTP 429/);
  await assert.rejects(fetchAdsb({ get: async () => ({ ac: [] }), wait, providers, cooldown, now: 2 }), /przerwa/);
});

test("sliceHistory never returns the live bundle: the response cache compares object identity", () => {
  const bundle = emptyHistory(12);
  const first = sliceHistory(bundle, 12);
  stampHistory(bundle, { generated_at: "2030-01-01T00:00:00.000Z", voivodeships: VOIV.map((v) => ({ id: v.id, points: 1 })), objects: [], signals: [] });
  const second = sliceHistory(bundle, 12);
  assert.notEqual(first, second);
  assert.notEqual(second, bundle);
  assert.equal(second.generated_at, "2030-01-01T00:00:00.000Z");
  assert.equal(sliceHistory(bundle, 1).n, 60);
});
