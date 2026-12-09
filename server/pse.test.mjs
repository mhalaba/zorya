import test from "node:test";
import assert from "node:assert/strict";
import { parsePseSnapshot } from "./pse.mjs";

test("parsePseSnapshot extracts demand, generation, OZE share, net import and calm KSE status", () => {
  const snap = parsePseSnapshot({
    value: [
      {
        dtime: "2026-12-08 17:00:00",
        dtime_utc: "2026-12-08 16:00:00",
        period: "16:45 - 17:00",
        business_date: "2026-12-08",
        demand: 23500.4,
        jg: 22100.2,
        wi: 5800.1,
        pv: 120.0,
        swm_p: 900.0,
        swm_np: 500.2,
      },
    ],
  });
  assert.equal(snap.ok, true);
  assert.equal(snap.status, "normal");
  assert.equal(snap.demand_mw, 23500);
  assert.equal(snap.generation_mw, 22100);
  assert.equal(snap.wind_mw, 5800);
  assert.equal(snap.net_import_mw, 1400);
  assert.ok(snap.oze_share_pct > 25);

  const strained = parsePseSnapshot({
    value: [{ dtime_utc: "2026-12-08 18:00:00", demand: 25000, jg: 19500, wi: 400, pv: 0, swm_p: 3900, swm_np: 200 }],
  });
  assert.equal(strained.status, "strained");
});
